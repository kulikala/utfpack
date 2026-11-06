// Node side: builds the container that src/container.ts unpacks.
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function isText(data: Uint8Array): boolean {
  try {
    textDecoder.decode(data);
    return true;
  } catch {
    return false;
  }
}

function varintSize(value: number): number {
  let v = value;
  let size = 1;
  while (v >= 0x80) {
    v = Math.floor(v / 128);
    size++;
  }
  return size;
}

function writeVarint(out: Uint8Array, offset: number, value: number): number {
  let v = value;
  let p = offset;
  while (v >= 0x80) {
    out[p++] = (v & 0x7f) | 0x80;
    v = Math.floor(v / 128);
  }
  out[p++] = v;
  return p;
}

export function packContainer(
  entries: { name: string; data: Uint8Array }[],
): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const names = entries.map((entry) => encoder.encode(entry.name));
  const text = entries.map((entry) => isText(entry.data));
  const seen = new Set<string>();

  let total = varintSize(entries.length);
  for (let i = 0; i < entries.length; i++) {
    if (seen.has(entries[i]!.name)) {
      throw new TypeError(`utfpack: duplicate entry name: ${entries[i]!.name}`);
    }
    seen.add(entries[i]!.name);
    total += varintSize(names[i]!.length) + names[i]!.length;
    total += varintSize(entries[i]!.data.length * 2 + (text[i] ? 1 : 0));
    total += entries[i]!.data.length;
  }

  const out = new Uint8Array(total);
  let p = writeVarint(out, 0, entries.length);

  for (let i = 0; i < entries.length; i++) {
    const name = names[i]!;
    p = writeVarint(out, p, name.length);
    out.set(name, p);
    p += name.length;
    p = writeVarint(out, p, entries[i]!.data.length * 2 + (text[i] ? 1 : 0));
  }

  for (const entry of entries) {
    out.set(entry.data, p);
    p += entry.data.length;
  }

  return out;
}
