
import { wellFormedString, hex, toUint8 } from '../util/binary.mjs';

// Archival output is a candidate unless validated externally (e.g. veraPDF). Caller supplies licensed ICC bytes.
const xml = v =>
  wellFormedString(v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '\ufffd')
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

function documentSettings({ standard = 'PDF-1.7', metadata = {}, iccProfile, documentId } = {}) {
  if (!['PDF-1.7', 'PDF-2.0', 'PDF/A-2b'].includes(standard)) throw Error('Unsupported standard: ' + standard);
  const archival = standard === 'PDF/A-2b';
  const version = standard === 'PDF-2.0' ? '2.0' : '1.7';
  const id = documentId ?? hex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  if (!/^[0-9a-f]{32}$/i.test(id)) throw Error('documentId must be 32 hexadecimal characters');

  const profile = iccProfile ? toUint8(iccProfile) : null;
  if (archival && !profile) throw Error('PDF/A-2b candidate requires an RGB ICC profile');
  if (profile) {
    const d = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
    const tag = o => String.fromCharCode(...profile.slice(o, o + 4));
    if (
      profile.length < 132 ||
      d.getUint32(0) !== profile.length ||
      tag(36) !== 'acsp' ||
      tag(16) !== 'RGB ' ||
      !['mntr', 'prtr', 'scnr'].includes(tag(12)) ||
      ![2, 4].includes(profile[8])
    ) {
      throw Error('Invalid or unsupported RGB ICC profile');
    }
  }

  const parsedDate = new Date(metadata?.created ?? Date.now());
  if (Number.isNaN(parsedDate.getTime())) throw Error('Invalid metadata.created date');
  const date = parsedDate.toISOString();
  const uuid = id.toLowerCase().replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');

  const xmp = `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" ${archival ? 'xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"' : ''}>
<dc:format>application/pdf</dc:format><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xml(metadata?.title)}</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>${xml(metadata?.author)}</rdf:li></rdf:Seq></dc:creator><dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xml(metadata?.subject)}</rdf:li></rdf:Alt></dc:description><xmp:CreateDate>${date}</xmp:CreateDate><xmp:ModifyDate>${date}</xmp:ModifyDate><pdf:Producer>Ridulian (ridulian-pdf) 1.0.1</pdf:Producer><xmpMM:DocumentID>uuid:${uuid}</xmpMM:DocumentID><xmpMM:InstanceID>uuid:${uuid}</xmpMM:InstanceID>${archival ? '<pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>' : ''}</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
  return { archival, version, id, profile, xmp, standard };
}

export { xml, documentSettings };
