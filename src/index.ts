import { decode91 } from './base91.ts';

const r = (s: string) =>
  new Response(
    new Blob([decode91(s)]).stream().pipeThrough(
      new DecompressionStream('deflate-raw'),
    ),
  );

export function decode(s: string): Promise<Uint8Array<ArrayBuffer>> {
  return r(s).arrayBuffer().then((b) => new Uint8Array(b));
}

export function decodeText(s: string): Promise<string> {
  return r(s).text();
}

export function decodeJSON<T = unknown>(s: string): Promise<T> {
  return r(s).json();
}
