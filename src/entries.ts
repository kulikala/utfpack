import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';

export async function inflateRaw(
  data: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function unpackDeflated(data: Uint8Array): Promise<Unpacked> {
  return unpackContainer(await inflateRaw(data));
}

export function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
