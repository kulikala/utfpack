import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';

export async function inflateRaw(
  data: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Response(data as BodyInit).body!.pipeThrough(
    new DecompressionStream('deflate-raw'),
  );
  return (new Response(stream) as Response & {
    bytes(): Promise<Uint8Array<ArrayBuffer>>;
  }).bytes();
}

export async function unpackDeflated(data: Uint8Array): Promise<Unpacked> {
  return unpackContainer(await inflateRaw(data));
}

export function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
