// Container: varint(count), then per entry varint(name bytes), name (UTF-8), varint(length * 2 + text flag),
// then all data concatenated. Varints are LEB128. Text entries are returned as strings.
export type Unpacked = Record<string, string | Uint8Array>;

export function unpackContainer(b: Uint8Array): Unpacked {
  let p = 0;
  const varint = (): number => {
    let x = 0;
    let scale = 1;
    let c: number;
    do {
      c = b[p++]!;
      x += (c & 127) * scale;
      scale *= 128;
    } while (c > 127);
    return x;
  };
  const decoder = new TextDecoder();
  const meta: [string, number][] = [];
  for (let n = varint(); n > 0; n--) {
    const len = varint();
    meta.push([decoder.decode(b.subarray(p, (p += len))), varint()]);
  }
  const out: Unpacked = {};
  for (const [name, f] of meta) {
    const data = b.subarray(p, (p += Math.floor(f / 2)));
    out[name] = f % 2 ? decoder.decode(data) : data.slice();
  }
  if (p !== b.length) throw new Error('utfpack: corrupt data');
  return out;
}
