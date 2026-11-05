import {
  CHARS_RANGES,
  CHARS_COUNT,
} from './tables/chars.ts';
import {
  BYTES_RANGES_1,
  BYTES_RANGES_2,
  BYTES_RANGES_3,
  BYTES_RANGES_4,
  BYTES_COUNT_1,
  BYTES_COUNT_2,
  BYTES_COUNT_3,
  BYTES_COUNT_4,
} from './tables/bytes.ts';

export interface ProfileClass {
  readonly count: number;
  readonly width: number;
  readonly ranges: readonly number[];
}

export interface Profile {
  readonly name: string;
  readonly classes: readonly ProfileClass[];
  readonly L: number;
}

export const chars: Profile = {
  name: 'chars',
  classes: [{ count: CHARS_COUNT, width: 1, ranges: CHARS_RANGES }],
  L: 256,
};

export const bytes: Profile = {
  name: 'bytes',
  classes: [
    { count: BYTES_COUNT_1, width: 1, ranges: BYTES_RANGES_1 },
    { count: BYTES_COUNT_2, width: 2, ranges: BYTES_RANGES_2 },
    { count: BYTES_COUNT_3, width: 3, ranges: BYTES_RANGES_3 },
    { count: BYTES_COUNT_4, width: 4, ranges: BYTES_RANGES_4 },
  ],
  L: 1024,
};
