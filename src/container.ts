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
  // fatal: the packer marks an entry as text only when its bytes are valid UTF-8
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
  const text = (d: Uint8Array): string => {
    try {
      return decoder.decode(d);
    } catch {
      return corrupt();
    }
  };
  const meta: [string, number][] = [];
  const count = size();
  need(count);
  for (let n = count; n > 0; n--) {
    const len = size();
    need(len);
    const name = text(b.subarray(p, (p += len)));
    meta.push([name, size()]);
  }
  const out: Unpacked = {};
  for (const [name, f] of meta) {
    // f can exceed 2^31, so no bit operators
    const len = Math.floor(f / 2);
    need(len);
    if (Object.hasOwn(out, name)) corrupt();
    const data = b.subarray(p, (p += len));
    Object.defineProperty(out, name, {
      value: f % 2 ? text(data) : data.slice(),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  if (p !== b.length) corrupt();
  return out;
}
