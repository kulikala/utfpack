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
    // 0xa0-0x7ff without the format characters (Cf):
    // U+00AD, U+0600-0605, U+061C, U+06DD, U+070F
    {
      count: 1878,
      width: 2,
      ranges: [0xa0, 13, 0xae, 1362, 0x606, 22, 0x61d, 192, 0x6de, 49, 0x710, 240],
    },
    // 0x800-0xfffd without the surrogates, U+2028, U+2029, U+FDD0-FDEF, U+FEFF
    // and the format characters (Cf): U+0890, U+0891, U+08E2, U+180E,
    // U+200B-200F, U+202A-202E, U+2060-2064, U+2066-206F, U+FFF9-FFFB
    {
      count: 61371,
      width: 3,
      ranges: [
        0x800, 144,
        0x892, 80,
        0x8e3, 3883,
        0x180f, 2044,
        0x2010, 24,
        0x202f, 49,
        0x2065, 1,
        0x2070, 46992,
        0xe000, 7632,
        0xfdf0, 271,
        0xff00, 249,
        0xfffc, 2,
      ],
    },
  ],
  L: 1024,
};
