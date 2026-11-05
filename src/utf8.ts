import { decodeBytes } from './engine.ts';
import { unframe } from './frame.ts';
import { utf8 } from './profiles.ts';

export { utf8 };

const r = (body: Uint8Array<ArrayBuffer>) =>
  new Response(
    new Blob([body]).stream().pipeThrough(
      new DecompressionStream('deflate-raw'),
    ),
  );

export function decode(s: string): Promise<Uint8Array<ArrayBuffer>> {
  const { deflated, body } = unframe(decodeBytes(utf8, s));
  if (!deflated) return Promise.resolve(body);
  return r(body).arrayBuffer().then((b) => new Uint8Array(b));
}

export function decodeText(s: string): Promise<string> {
  const { deflated, body } = unframe(decodeBytes(utf8, s));
  if (!deflated) return Promise.resolve(new TextDecoder().decode(body));
  return r(body).text();
}

export function decodeJSON<T = unknown>(s: string): Promise<T> {
  const { deflated, body } = unframe(decodeBytes(utf8, s));
  if (!deflated) {
    return Promise.resolve(JSON.parse(new TextDecoder().decode(body)) as T);
  }
  return r(body).json();
}
