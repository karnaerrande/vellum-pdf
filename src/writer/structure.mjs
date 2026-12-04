
import { utf16hex } from '../util/binary.mjs';
import { VALID_STRUCT_ROLES } from '../capture/semantic.mjs';

function pdfLiteralId(s) {
  return '(' + String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[\r\n]/g, ' ') + ')';
}

function writeStructure(w, semantic, tree, pageRefs, marks, annotationMarks, formMarks = []) {
  if (!semantic || !Array.isArray(semantic.nodes) || !semantic.nodes.length) {
    throw Error('Invalid semantic structure in IR');
  }
  for (const item of semantic.nodes) {
    if (!VALID_STRUCT_ROLES.has(item.role)) throw Error('Invalid semantic role: ' + item.role);
  }
  const refs = semantic.nodes.map(() => w.reserve());
  const entries = new Map();
  for (let i = 0; i < pageRefs.length; i++) {
    entries.set(
      i,
      marks[i].map(id => {
        if (!Number.isInteger(id) || id < 0 || id >= refs.length) throw Error('Invalid semantic owner reference');
        return refs[id] + ' 0 R';
      })
    );
  }
  for (const fm of formMarks) {
    entries.set(
      fm.key,
      fm.owners.map(id => {
        if (!Number.isInteger(id) || id < 0 || id >= refs.length) throw Error('Invalid semantic owner reference');
        return refs[id] + ' 0 R';
      })
    );
  }
  for (const a of annotationMarks) {
    if (!Number.isInteger(a.owner) || a.owner < 0 || a.owner >= refs.length) {
      throw Error('Invalid annotation semantic owner');
    }
    entries.set(a.key, refs[a.owner] + ' 0 R');
  }

  const parentTree = w.add(
    `<< /Nums [${[...entries]
      .sort((a, b) => a[0] - b[0])
      .map(([key, value]) => `${key} ${Array.isArray(value) ? '[' + value.join(' ') + ']' : value}`)
      .join(' ')}] >>`
  );

  const content = semantic.nodes.map(() => []);
  for (let i = 0; i < marks.length; i++) {
    marks[i].forEach((owner, mcid) => {
      content[owner].push(`<< /Type /MCR /Pg ${pageRefs[i]} 0 R /MCID ${mcid} >>`);
    });
  }
  for (const fm of formMarks) {
    fm.owners.forEach((owner, mcid) => {
      content[owner].push(`<< /Type /MCR /Pg ${pageRefs[fm.page]} 0 R /Stm ${fm.streamId} 0 R /MCID ${mcid} >>`);
    });
  }
  for (const a of annotationMarks) {
    content[a.owner].push(`<< /Type /OBJR /Pg ${pageRefs[a.page]} 0 R /Obj ${a.annot} 0 R >>`);
  }

  const validElemIds = new Set(semantic.nodes.map(n => n.elemId).filter(Boolean));
  for (const item of semantic.nodes) {
    const kids = [...(item.kids || []).map(id => refs[id] + ' 0 R'), ...content[item.id]];
    const attrs = [];
    if (item.scope && ['Row', 'Column', 'Both'].includes(item.scope)) attrs.push('/Scope /' + item.scope);
    if (item.rowSpan > 1) attrs.push('/RowSpan ' + Math.trunc(item.rowSpan));
    if (item.colSpan > 1) attrs.push('/ColSpan ' + Math.trunc(item.colSpan));
    if (Array.isArray(item.headers)) {
      const matched = item.headers.filter(h => validElemIds.has(h));
      if (matched.length) attrs.push(`/Headers [${matched.map(pdfLiteralId).join(' ')}]`);
    }
    w.set(
      refs[item.id],
      `<< /Type /StructElem /S /${item.role} /P ${item.parent === null ? tree : refs[item.parent]} 0 R ${item.elemId ? `/ID ${pdfLiteralId(item.elemId)}` : ''} /K [${kids.join(' ')}] ${item.lang ? '/Lang <FEFF' + utf16hex(item.lang) + '>' : ''} ${item.alt ? '/Alt <FEFF' + utf16hex(item.alt) + '>' : ''} ${attrs.length ? '/A << /O /Table ' + attrs.join(' ') + ' >>' : ''} >>`
    );
  }
  const nextKey = pageRefs.length + formMarks.length + annotationMarks.length;
  w.set(tree, `<< /Type /StructTreeRoot /K [${refs[0]} 0 R] /ParentTree ${parentTree} 0 R /ParentTreeNextKey ${nextKey} >>`);
}

export { pdfLiteralId, writeStructure };
