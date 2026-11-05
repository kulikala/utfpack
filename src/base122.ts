// Reference implementation of base-122 for size comparison. Spec: kevinAlbs/Base122 (MIT).

const ILLEGALS = [0, 10, 13, 34, 38, 92] as const;
const SHORTENED = 0b111;

export function encode(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const out: number[] = [];
  let byteIndex = 0;
  let bitOffset = 0;

  function get7(): number | null {
    if (byteIndex >= data.length) return null;
    const first = data[byteIndex];

    if (bitOffset <= 1) {
      const bits = (first >>> (1 - bitOffset)) & 0x7f;
      bitOffset += 7;
      if (bitOffset >= 8) {
        bitOffset -= 8;
        byteIndex++;
      }
      return bits;
    }

    const takeFirst = 8 - bitOffset;
    const firstPart = (first & ((1 << takeFirst) - 1)) << (7 - takeFirst);
    byteIndex++;
    bitOffset = 0;
    if (byteIndex >= data.length) return firstPart;

    const takeSecond = 7 - takeFirst;
    const secondPart = data[byteIndex] >>> (8 - takeSecond);
    bitOffset = takeSecond;
    return firstPart | secondPart;
  }

  for (;;) {
    const bits = get7();
    if (bits === null) break;

    const illegalIndex = ILLEGALS.indexOf(bits as (typeof ILLEGALS)[number]);
    if (illegalIndex === -1) {
      out.push(bits);
      continue;
    }

    let nextBits = get7();
    let b1 = 0b11000010;
    const b2 = 0b10000000;
    if (nextBits === null) {
      b1 |= SHORTENED << 2;
      nextBits = bits;
    } else {
      b1 |= illegalIndex << 2;
    }
    b1 |= (nextBits & 0b01000000) > 0 ? 1 : 0;
    out.push(b1, b2 | (nextBits & 0b00111111));
  }

  return Uint8Array.from(out);
}

export function decode(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const text = new TextDecoder('utf-8').decode(data);
  const out: number[] = [];
  let curByte = 0;
  let bitOfByte = 0;

  function push7(value: number): void {
    const byte = (value << 1) & 0xff;
    curByte |= byte >>> bitOfByte;
    bitOfByte += 7;
    if (bitOfByte >= 8) {
      out.push(curByte);
      bitOfByte -= 8;
      curByte = (byte << (7 - bitOfByte)) & 0xff;
    }
  }

  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 127) {
      const illegalIndex = (c >>> 8) & 0b111;
      if (illegalIndex !== SHORTENED) push7(ILLEGALS[illegalIndex]);
      push7(c & 0x7f);
    } else {
      push7(c);
    }
  }

  return Uint8Array.from(out);
}
