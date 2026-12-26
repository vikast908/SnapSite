// Builds a ZIP as a Blob made of the input blobs, so large archives stay on disk.
const TABLE = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
const COMPRESSIBLE = /\.(html|css|js|json|svg|md|txt|jsonl|cdxj)$/;
const MAX = 0xffffffff;

export function crc32(bytes) {
  let crc = MAX;
  for (let i = 0; i < bytes.length; i++) crc = TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ MAX) >>> 0;
}

function header(signature, fields, name) {
  const size = 4 + fields.reduce((sum, [width]) => sum + width, 0);
  const view = new DataView(new ArrayBuffer(size));
  view.setUint32(0, signature, true);
  let offset = 4;
  for (const [width, value] of fields) {
    if (width === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
    offset += width;
  }
  return name ? [view.buffer, name] : [view.buffer];
}

/** @param entries (async) iterable of { name, data: Blob | string, store?: boolean } */
export async function createZip(entries, date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts = [];
  const directory = [];
  let offset = 0;
  let count = 0;
  for await (const { name, data, store } of entries) {
    const blob = data instanceof Blob ? data : new Blob([data]);
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    let body = blob;
    let method = 0;
    if (!store && COMPRESSIBLE.test(name)) {
      body = await new Response(blob.stream().pipeThrough(new CompressionStream('deflate-raw'))).blob();
      method = 8;
    }
    const encoded = new TextEncoder().encode(name);
    const shared = [[2, 0x0800], [2, method], [2, time], [2, day], [4, crc], [4, body.size], [4, blob.size], [2, encoded.length], [2, 0]];
    const local = header(0x04034b50, [[2, 20], ...shared], encoded);
    directory.push(...header(0x02014b50, [[2, 20], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]], encoded));
    parts.push(...local, body);
    offset += 30 + encoded.length + body.size;
    count++;
    if (offset > MAX || count > 0xffff) throw new Error('This archive is larger than the 4 GB ZIP limit. Export fewer pages at a time.');
  }
  const directorySize = directory.reduce((sum, part) => sum + part.byteLength, 0);
  const end = header(0x06054b50, [[2, 0], [2, 0], [2, count], [2, count], [4, directorySize], [4, offset], [2, 0]]);
  return new Blob([...parts, ...directory, ...end], { type: 'application/zip' });
}
