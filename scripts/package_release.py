"""Build clean reproducible source ZIP and audit both source ZIP and npm tarball for hygiene."""
import json, os, pathlib, re, shutil, subprocess, sys, tarfile, tempfile, zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
EXCLUDE_DIRS = {'.git', '.venv', 'node_modules', 'test-output', '__pycache__', '.pytest_cache'}
FORBIDDEN_EXTS = {'.ttf', '.otf', '.woff', '.woff2', '.eot', '.icc', '.icm'}
TEXT_EXTS = {'.mjs', '.js', '.ts', '.mts', '.json', '.md', '.py', '.html', '.yml', '.yaml', '.xml', '.txt'}
MACHINE_PATH_RE = re.compile(r'([A-Za-z]:\\Users\\[A-Za-z0-9_.-]+|/Users/[A-Za-z0-9_.-]+)', re.IGNORECASE)


def sh(cmd: list[str], cwd: pathlib.Path = ROOT) -> str:
    exe = shutil.which(cmd[0]) or cmd[0]
    p = subprocess.run([exe, *cmd[1:]], cwd=str(cwd), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
    if p.returncode != 0:
        raise RuntimeError(f"Command failed ({' '.join(cmd)}):\n{p.stdout}")
    return p.stdout


def main():
    pkg = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))
    pkg_name = pkg['name']
    version = pkg['version']
    assert pkg.get('dependencies') is None, 'Core package must remain zero-dependency (no runtime dependencies)'
    assert pkg.get('license') == 'MIT', 'Expected MIT license in package.json'
    assert (ROOT / 'LICENSE').is_file(), 'Expected LICENSE file in repository root'

    print('1. Checking baseline/ integrity...')
    diff_baseline = sh(['git', 'diff', '--name-only', '6a1526c', '--', 'baseline'])
    assert diff_baseline.strip() == '', f'baseline/ must remain untouched! Modified: {diff_baseline}'

    print('2. Syncing lockfile & running syntax, standalone parity, TypeScript, and Node unit checks...')
    sh(['npm', 'install', '--package-lock-only'])
    sh(['npm', 'run', 'check'])
    sh(['npm', 'run', 'check:standalone'])
    sh(['npm', 'run', 'typecheck'])
    sh(['node', 'examples/minimal-js/example.mjs'])
    sh(['npm', 'run', 'test:unit'])

    print('3. Running npm pack --dry-run and npm pack...')
    dry_out = sh(['npm', 'pack', '--dry-run'])
    print(dry_out.strip())
    pack_out = sh(['npm', 'pack']).strip().splitlines()[-1].strip()
    tgz_path = ROOT / pack_out
    assert tgz_path.is_file(), f'Expected tarball {tgz_path}'

    # Audit tarball entries
    with tarfile.open(tgz_path, 'r:gz') as tf:
        tgz_names = sorted(tf.getnames())
        print('Tarball entries:', tgz_names)
        for name in tgz_names:
            ext = pathlib.Path(name).suffix.lower()
            assert ext not in FORBIDDEN_EXTS, f'Forbidden font/ICC binary in tarball: {name}'
            assert not name.startswith('package/tests/'), f'Tests should be excluded from runtime tarball: {name}'
            assert not name.startswith('package/baseline/'), f'Baseline reports excluded from runtime tarball: {name}'

    print('4. Installing packed tarball into a fresh isolated project and verifying runtime + TypeScript...')
    with tempfile.TemporaryDirectory(prefix='dompdf-fresh-') as tmp:
        tmp_dir = pathlib.Path(tmp)
        (tmp_dir / 'package.json').write_text(
            json.dumps({'name': 'fresh-consumer-test', 'version': '1.0.0', 'type': 'module', 'private': True}, indent=2),
            encoding='utf-8'
        )
        sh(['npm', 'install', '--no-audit', '--no-fund', str(tgz_path)], cwd=tmp_dir)

        # Runtime ESM verification (root export, subpath export, and package.json export)
        (tmp_dir / 'verify.mjs').write_text(
            f"""
            import assert from 'node:assert/strict';
            import {{ compilePDF, compilePDFAsync, indexPageOperations }} from '{pkg_name}';
            import {{ compilePDF as compileSubpath }} from '{pkg_name}/ridulian.mjs';
            import {{ compilePDF as compileCompat }} from '{pkg_name}/dom-pdf.mjs';
            import pkgMeta from '{pkg_name}/package.json' with {{ type: 'json' }};
            assert.equal(compilePDF, compileSubpath);
            assert.equal(compilePDF, compileCompat);
            assert.equal(pkgMeta.name, '{pkg_name}');
            assert.equal(pkgMeta.version, '{version}');
            const ir = {{
              width: 300,
              height: 200,
              ops: [{{ type: 'text', x: 20, y: 20, w: 80, h: 18, baseline: 34, size: 14, value: 'Packed Tarball OK', font: 'Helvetica', color: [0, 0, 0, 1], clips: [] }}],
              warnings: []
            }};
            assert.equal(indexPageOperations(ir.ops, [[0, 200]])[0].length, 1);
            const syncRes = compilePDF(ir, {{ metadata: {{ title: 'Tarball Verify' }} }});
            const asyncRes = await compilePDFAsync(ir, {{ compress: true }});
            assert.equal(syncRes.pages, 1);
            assert.equal(asyncRes.conformanceVerified, false);
            assert.ok(asyncRes.bytes.byteLength > 200);
            console.log('Fresh project runtime import OK (root + subpath + package.json):', asyncRes.bytes.byteLength, 'bytes');
            """,
            encoding='utf-8'
        )
        print(sh(['node', 'verify.mjs'], cwd=tmp_dir).strip())

        # TypeScript package-exports verification under BOTH NodeNext and Bundler resolution modes
        (tmp_dir / 'verify.ts').write_text(
            f"""
            import {{ renderPDF, compilePDF, type DocumentIR, type RenderPDFResult }} from '{pkg_name}';
            import {{ compilePDFAsync }} from '{pkg_name}/dom-pdf.mjs';
            export async function checkTypes(ir: DocumentIR): Promise<RenderPDFResult> {{
              void renderPDF;
              void compilePDF(ir, {{ standard: 'PDF-1.7', scale: 'fit' }});
              return compilePDFAsync(ir, {{ standard: 'PDF-2.0', compress: true }});
            }}
            """,
            encoding='utf-8'
        )
        tsc_bin = ROOT / 'node_modules' / '.bin' / ('tsc.cmd' if os.name == 'nt' else 'tsc')
        for mode_name, mod_opt, res_opt in [
            ('NodeNext', 'NodeNext', 'NodeNext'),
            ('Bundler', 'ESNext', 'Bundler')
        ]:
            cfg_path = tmp_dir / f'tsconfig.{mode_name}.json'
            cfg_path.write_text(
                json.dumps({
                    'compilerOptions': {
                        'target': 'ES2022',
                        'module': mod_opt,
                        'moduleResolution': res_opt,
                        'lib': ['ES2023', 'DOM'],
                        'strict': True,
                        'noEmit': True
                    },
                    'include': ['verify.ts']
                }, indent=2),
                encoding='utf-8'
            )
            sh([str(tsc_bin), '-p', str(cfg_path)], cwd=tmp_dir)
            print(f'Fresh project TypeScript ({mode_name}) resolution OK')

    print('5. Building clean source archive ZIP and auditing every file for font/ICC/path hygiene...')
    zip_name = f'{pkg_name}-{version}-source.zip'
    zip_path = ROOT / zip_name
    if zip_path.exists():
        zip_path.unlink()

    zip_entries = []
    with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in sorted(ROOT.rglob('*')):
            rel = path.relative_to(ROOT)
            if any(part in EXCLUDE_DIRS for part in rel.parts):
                continue
            if path.is_dir():
                continue
            if path.name.endswith('.tgz') or path.name.endswith('.zip'):
                continue
            ext = path.suffix.lower()
            assert ext not in FORBIDDEN_EXTS, f'Forbidden standalone font/ICC binary found in workspace: {rel}'
            if ext in TEXT_EXTS:
                txt = path.read_text(encoding='utf-8')
                m = MACHINE_PATH_RE.search(txt)
                assert not m, f'Machine-specific path ({m.group(0)!r}) found in {rel}'
            arcname = f'{pkg_name}-{version}/{rel.as_posix()}'
            zf.write(path, arcname)
            zip_entries.append(arcname)

    summary = {
        'package_name': pkg_name,
        'version': version,
        'license': pkg['license'],
        'npm_tarball': tgz_path.name,
        'npm_tarball_bytes': tgz_path.stat().st_size,
        'npm_tarball_files': tgz_names,
        'source_zip': zip_path.name,
        'source_zip_bytes': zip_path.stat().st_size,
        'source_zip_file_count': len(zip_entries),
        'fresh_project_install_verified': True,
        'zero_font_binaries_verified': True,
        'zero_icc_binaries_verified': True,
        'zero_machine_paths_verified': True,
        'baseline_untouched_verified': True
    }
    (ROOT / 'reports' / 'packaging-report.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
    # Re-include updated packaging-report.json in source ZIP so ZIP contains complete reports
    with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in sorted(ROOT.rglob('*')):
            rel = path.relative_to(ROOT)
            if any(part in EXCLUDE_DIRS for part in rel.parts) or path.is_dir():
                continue
            if path.name.endswith('.tgz') or path.name.endswith('.zip'):
                continue
            zf.write(path, f'{pkg_name}-{version}/{rel.as_posix()}')
    summary['source_zip_bytes'] = zip_path.stat().st_size
    (ROOT / 'reports' / 'packaging-report.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
    print(json.dumps(summary, indent=2))


if __name__ == '__main__':
    main()
