export type UtfpackErrorCode =
  | 'invalid-char'
  | 'bad-length'
  | 'bad-value'
  | 'bad-version'
  | 'inflate'
  | 'too-large'
  | 'unsupported';

export class UtfpackError extends Error {
  readonly code: UtfpackErrorCode;
  constructor(code: UtfpackErrorCode, message?: string) {
    super(message ?? `utfpack: ${code}`);
    this.name = 'UtfpackError';
    this.code = code;
  }
}
