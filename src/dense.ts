import { decodeBytes } from './engine.ts';
import { unframe } from './frame.ts';
import { dense } from './profiles.ts';

export { UtfpackError } from './errors.ts';
export type { UtfpackErrorCode } from './errors.ts';

const r = (body: Uint8Array<ArrayBuffer>) =>
  new Response(
    new Blob([body]).stream().pipeThrough(
      new DecompressionStream('deflate-raw'),
    ),
  );

export async function decode(s: string): Promise<Uint8Array<ArrayBuffer>> {
  const { deflated, body } = unframe(decodeBytes(dense, s));
  if (!deflated) return body.slice();
  return new Uint8Array(await r(body).arrayBuffer());
}

export async function decodeText(s: string): Promise<string> {
  const { deflated, body } = unframe(decodeBytes(dense, s));
  if (!deflated) return new TextDecoder().decode(body);
  return r(body).text();
}

export async function decodeJSON<T = unknown>(s: string): Promise<T> {
  const { deflated, body } = unframe(decodeBytes(dense, s));
  if (!deflated) {
    return JSON.parse(new TextDecoder().decode(body)) as T;
  }
  return r(body).json();
}
