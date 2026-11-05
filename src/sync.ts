import { inflateSync } from 'fflate';
import { decode91 } from './base91.ts';

export function decodeSync(s: string): Uint8Array {
  if (s.length === 0) throw TypeError('utfpack: invalid character');
  return inflateSync(decode91(s));
}

export function decodeTextSync(s: string): string {
  return new TextDecoder().decode(decodeSync(s));
}

export function decodeJSONSync<T = unknown>(s: string): T {
  return JSON.parse(decodeTextSync(s)) as T;
}
