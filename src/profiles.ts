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

export const dense: Profile = {
  name: 'dense',
  classes: [
    { count: 91, width: 1, ranges: [0x20, 2, 0x23, 25, 0x3d, 31, 0x5d, 3, 0x61, 30] },
    { count: 1888, width: 2, ranges: [0xa0, 1888] },
    {
      count: 61403,
      width: 3,
      ranges: [
        0x800, 0x1828,
        0x202a, 0xb7d6,
        0xe000, 0x1dd0,
        0xfdf0, 0x10f,
        0xff00, 0xfe,
      ],
    },
  ],
  L: 1024,
};
