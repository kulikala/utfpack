import { describe, expect, test } from 'vitest';
import { encode, decode } from '../src/index.ts';
import { decodeBytes, encodeBytes } from '../src/engine.ts';
import { buildHeader } from '../src/frame.ts';
import { UtfpackError } from '../src/errors.ts';
import { chars, bytes } from '../src/profiles.ts';
import type { Profile } from '../src/profiles.ts';

function expectSyncCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(UtfpackError);
  expect((caught as { code?: string }).code).toBe(code);
}

describe('errors (I-16)', () => {
  test('invalid-char: characters outside the table', () => {
    expectSyncCode(() => decodeBytes(chars, ' '), 'invalid-char');
    expectSyncCode(() => decodeBytes(chars, '\n'), 'invalid-char');
    expectSyncCode(() => decodeBytes(bytes, '\n'), 'invalid-char');
  });

  test('bad-length: a bytes block crosses L', () => {
    expectSyncCode(() => decodeBytes(bytes, 'a'.repeat(1023) + 'é'), 'bad-length');
  });

  test('bad-value: X >= 256^k', () => {
    const t3: Profile = {
      name: 't3',
      classes: [{ count: 3, width: 1, ranges: [0x61, 3] }],
      L: 6,
    };
    expectSyncCode(() => decodeBytes(t3, 'cccccc'), 'bad-value');
  });

  test('empty string is bad-length', () => {
    expectSyncCode(() => decode('', { profile: chars }), 'bad-length');
  });

  test('bad-version: header with version 1', () => {
    const header = buildHeader({ deflated: false, pad: 0, version: 1 });
    const text = encodeBytes(chars, new Uint8Array([header, 1, 2, 3]));
    expectSyncCode(() => decode(text, { profile: chars }), 'bad-version');
  });

  test('corrupt deflate body is inflate', () => {
    const header = buildHeader({ deflated: true, pad: 0 });
    const text = encodeBytes(chars, new Uint8Array([header, 0xff, 0xff, 0xff, 0xff]));
    expectSyncCode(() => decode(text, { profile: chars }), 'inflate');
  });

  test('deflate flag with an empty body is inflate', () => {
    const header = buildHeader({ deflated: true, pad: 0 });
    const text = encodeBytes(chars, new Uint8Array([header]));
    expectSyncCode(() => decode(text, { profile: chars }), 'inflate');
  });

  test('maxOutput exceeded is too-large', () => {
    const data = new Uint8Array(10_000);
    const text = encode(data, { profile: chars, compress: true });
    expectSyncCode(() => decode(text, { profile: chars, maxOutput: 100 }), 'too-large');
  });
});
