import { Inflate } from 'fflate';
import { UtfpackError } from './errors.ts';

const CHUNK_SIZE = 8192;

export function inflate(
  body: Uint8Array,
  maxOutput?: number,
): Uint8Array<ArrayBuffer> {
  if (body.length === 0) throw new UtfpackError('inflate');

  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  let failure: UtfpackError | null = null;

  const stream = new Inflate((chunk: Uint8Array<ArrayBuffer>) => {
    if (failure !== null) return;
    total += chunk.length;
    if (maxOutput !== undefined && total > maxOutput) {
      failure = new UtfpackError('too-large');
      return;
    }
    chunks.push(chunk);
  });

  try {
    for (let offset = 0; offset < body.length; offset += CHUNK_SIZE) {
      const end = Math.min(offset + CHUNK_SIZE, body.length);
      stream.push(body.subarray(offset, end), end === body.length);
      if (failure !== null) throw failure;
    }
  } catch (err) {
    if (failure !== null) throw failure;
    if (err instanceof UtfpackError) throw err;
    throw new UtfpackError('inflate');
  }

  if (failure !== null) throw failure;
  if (maxOutput !== undefined && total > maxOutput) {
    throw new UtfpackError('too-large');
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
