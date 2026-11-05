function decode64(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

const r = (s: string) =>
  new Response(
    new Blob([decode64(s)]).stream().pipeThrough(
      new DecompressionStream('deflate-raw'),
    ),
  );

export async function decode(s: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await r(s).arrayBuffer());
}

export async function decodeText(s: string): Promise<string> {
  return r(s).text();
}

export async function decodeJSON<T = unknown>(s: string): Promise<T> {
  return r(s).json();
}
