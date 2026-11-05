import { UtfpackError } from './errors.ts';

export function hasDecompressionStream(): boolean {
  return typeof DecompressionStream !== 'undefined';
}

export async function inflateStream(
  body: Uint8Array<ArrayBuffer>,
  maxOutput?: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  let writeFailure: unknown = null;
  const writerDone = (async () => {
    try {
      await writer.write(body);
      await writer.close();
    } catch (err) {
      writeFailure = err;
    }
  })();

  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.length;
      if (maxOutput !== undefined && total > maxOutput) {
        throw new UtfpackError('too-large');
      }
      chunks.push(value);
    }
  } catch (err) {
    try {
      await reader.cancel();
    } catch {
      // ignore cancellation failure
    }
    await writerDone;
    if (err instanceof UtfpackError) throw err;
    throw new UtfpackError('inflate');
  }

  await writerDone;
  if (writeFailure !== null) throw new UtfpackError('inflate');

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
