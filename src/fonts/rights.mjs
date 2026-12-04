
import { toUint8 } from '../util/binary.mjs';

function checkFontRights(input, subset) {
  const b = toUint8(input);
  if (b.byteLength < 12) throw Error('Invalid font binary');
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const count = d.getUint16(4);
  if (12 + count * 16 > b.byteLength) throw Error('Invalid font table directory');
  for (let j = 0; j < count; j++) {
    const o = 12 + j * 16;
    if (String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]) === 'OS/2') {
      const off = d.getUint32(o + 8);
      const len = d.getUint32(o + 12);
      if (len < 10 || off + 10 > b.byteLength) throw Error('Invalid OS/2 font table');
      const flags = d.getUint16(off + 8);
      // OpenType spec: bits 0-3 define usage permissions; if multiple bits are set (v0-v2), least restrictive wins.
      // Restricted License (0x0002) forbids embedding unless Preview & Print (0x0004) or Editable (0x0008) is also set.
      const perm = flags & 0x000f;
      if (perm === 0x0002) throw Error('Font embedding restricted by fsType (Restricted License)');
      if (flags & 0x0200) throw Error('Font embedding restricted by fsType (Bitmap embedding only)');
      if (subset && (flags & 0x0100)) throw Error('Font forbids subsetting; disable subsetFonts');
    }
  }
}

export { checkFontRights };
