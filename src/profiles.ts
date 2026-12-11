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

/**
 * The dense alphabet in three classes, 1, 2 and 3 UTF-8 bytes wide: the
 * characters that NFC, NFD, NFKC and NFKD leave as they are, without controls,
 * format characters, unassigned code points, whitespace other than U+0020,
 * default ignorable characters, U+FFFC, U+FFFD and the ASCII characters
 * " < \ ` (Unicode 17.0.0). scripts/dense-alphabet.py derives the table.
 *
 * Each class is a list of ranges: the gap from the end of the previous range,
 * then the length, each a little-endian base-32 number whose digits of 32 or
 * more are followed by more digits.
 */
export const DENSE_TABLE: readonly string[] = [
  "W121P1V131U",
  "X57111211124231316191625261916251H2K29161827262I2OW12D2JP162G2a1226Ey39V625Rm34133311HH177P517P3123162113143A1V1M2113143N2B7t12D42226262C22s11c12k11323k111121219R46HAB1155a1LG144d2111G128162214W1211UTv2B1Eh19732",
  "WW2M4191317F1P511B5W1Gg1w1b117121531I1F22T48222M17113431G1H24O76422M17112122Y119A2311E9131M17121531I1F24C71B8222M17121531X134IB11633121132111232333CM1LLA8131N1G31Q312224A7A39131N1A1531U3124A12H9131f121G2431A4Q5I3O191127VA41Cm111C88Db1211151O111A11A125119A42W1C1B2R1111142314141414141C13O125n18161Db1c114KN443132734DC11A4e111512i11Y3No1Rc4142711142f1142X1142711142F1v1142Z25T3Q6s2262WK1S3v27IDJ329IED13Fq1W193A6A6B5A6v2752Y1115c2AVX113g125Bi14Q6B3v17t1h1A6A6Et2111111111131X1H81T9C3UDu1Me1NF3-15h12BB1L41612315i131B1I1SD1Y1X84w26m81151C3183212411183D17X281PY2131B12252311111114131716456m19124A2I1U3q114121N1115212G1212111M111A52222622222Y14m1464x12_7MBW5Xf11d33b31t42c82n3325j111512u181FN9717171717171717X1-2Y1Q141p2z7G1f16611351B111111111111111111111112111116212121212M12612C111111111111111111111112111116212121212M12437h1W32Ec29He28l11WCjaS3t19yAKl141AU4m2268m31i3O32813141N544A6u1Ao1QCOD1c18POU7l1ED1B471P1f1N3184A2V3o11132252111OG55C6262697171i149124p3814AszAN4n1aW2We6k821112A1111223eCX1hBIW22s18j13b22i11"
];

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';

export function expandTable(s: string): number[] {
  const ranges: number[] = [];
  let i = 0;
  const next = (): number => {
    let n = 0;
    let shift = 0;
    for (;;) {
      const d = DIGITS.indexOf(s[i++]!);
      if (d < 32) return n + d * 2 ** shift;
      n += (d - 32) * 2 ** shift;
      shift += 5;
    }
  };
  let end = 0;
  while (i < s.length) {
    const start = end + next();
    const length = next();
    ranges.push(start, length);
    end = start + length;
  }
  return ranges;
}

function denseClass(index: number): ProfileClass {
  const ranges = expandTable(DENSE_TABLE[index]!);
  let count = 0;
  for (let i = 1; i < ranges.length; i += 2) count += ranges[i]!;
  return { count, width: index + 1, ranges };
}

export const dense: Profile = {
  name: 'dense',
  classes: [denseClass(0), denseClass(1), denseClass(2)],
  L: 1024,
};
