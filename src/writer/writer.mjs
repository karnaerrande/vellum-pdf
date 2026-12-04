
import { ascii, bytes, codec } from '../util/binary.mjs';

class Writer {
  constructor() {
    this.objects = [null];
    this.streams = [];
  }
  reserve() {
    return this.objects.push(null) - 1;
  }
  set(i, s) {
    this.objects[i] = typeof s === 'string' ? ascii(s) : s;
  }
  add(s) {
    const i = this.reserve();
    this.set(i, s);
    return i;
  }
  stream(data, dict = '') {
    const id = this.reserve();
    this.writeStream(id, data, dict);
    if (!/\/Filter\b/.test(dict)) this.streams.push({ id, data, dict });
    return id;
  }
  writeStream(id, data, dict) {
    this.set(id, bytes(ascii(`<< /Length ${data.length} ${dict} >>\nstream\n`), data, ascii('\nendstream')));
  }
  async compress() {
    for (const { id, data, dict } of this.streams) {
      if (data.length < 64 || dict.includes('/Type /Metadata')) continue;
      const z = await codec(data, 'deflate', true);
      if (z.length + 24 < data.length) this.writeStream(id, z, dict + ' /Filter /FlateDecode');
    }
    this.streams = [];
  }
  finish(root, settings) {
    const chunks = [ascii(`%PDF-${settings.version}\n`), new Uint8Array([37, 226, 227, 207, 211, 10])];
    const offsets = [0];
    let pos = chunks.reduce((a, b) => a + b.length, 0);
    for (let i = 1; i < this.objects.length; i++) {
      if (!this.objects[i]) throw Error('Unresolved PDF object');
      if (pos > 9999999999) throw Error('PDF size exceeds xref byte offset limit');
      offsets.push(pos);
      const b = bytes(ascii(`${i} 0 obj\n`), this.objects[i], ascii('\nendobj\n'));
      chunks.push(b);
      pos += b.length;
    }
    chunks.push(
      ascii(
        `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets
          .slice(1)
          .map(x => String(x).padStart(10, '0') + ' 00000 n \n')
          .join('')}trailer\n<< /Size ${offsets.length} /Root ${root} 0 R /ID [<${settings.id}> <${settings.id}>] >>\nstartxref\n${pos}\n%%EOF\n`
      )
    );
    return bytes(...chunks);
  }
}

export { Writer };
