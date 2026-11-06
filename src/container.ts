// Container: varint(count), then per entry varint(name bytes), name (UTF-8), varint(length * 2 + text flag),
// then all data concatenated. Varints are LEB128. Text entries are returned as strings.
export type Unpacked = Record<string, string | Uint8Array>;

function corrupt(): never {
  throw Error('utfpack: corrupt data');
}

export function unpackContainer(b: Uint8Array): Unpacked {
  let p = 0;
  const size = (): number => {
    let x = 0;
    let s = 1;
    let c: number;
    do {
      if (p >= b.length) corrupt();
      c = b[p++]!;
      x += (c & 127) * s;
      s *= 128;
    } while (c > 127);
    return x;
  };
  const need = (n: number): void => {
    if (n > b.length - p) corrupt();
  };
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const meta: [string, number][] = [];
  const count = size();
  need(count);
  for (let n = count; n > 0; n--) {
    const len = size();
    need(len);
    const name = decoder.decode(b.subarray(p, (p += len)));
    meta.push([name, size()]);
  }
  const out: Unpacked = {};
  for (const [name, f] of meta) {
    const len = f >> 1;
    need(len);
    const data = b.subarray(p, (p += len));
    Object.defineProperty(out, name, {
      value: f & 1 ? decoder.decode(data) : data.slice(),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  if (p !== b.length) corrupt();
  return out;
}
