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

function putVarint(out: number[], value: number): void {
  let v = value;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
}

export function packContainer(
  entries: { name: string; data: Uint8Array }[],
): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const names = entries.map((entry) => encoder.encode(entry.name));
  const text = entries.map((entry) => isText(entry.data));
  const seen = new Set<string>();

  const out: number[] = [];
  putVarint(out, entries.length);

  for (let i = 0; i < entries.length; i++) {
    if (seen.has(entries[i]!.name)) {
      throw new TypeError(`utfpack: duplicate entry name: ${entries[i]!.name}`);
    }
    seen.add(entries[i]!.name);
    const name = names[i]!;
    putVarint(out, name.length);
    for (let j = 0; j < name.length; j++) out.push(name[j]!);
    putVarint(out, entries[i]!.data.length * 2 + (text[i] ? 1 : 0));
  }

  for (const entry of entries) {
    for (let j = 0; j < entry.data.length; j++) out.push(entry.data[j]!);
  }

  return Uint8Array.from(out);
}
