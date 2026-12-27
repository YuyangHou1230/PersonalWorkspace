// Local password generator used as a fallback when the backend `password_generate`
// command is unavailable. Uses crypto.getRandomValues with rejection sampling
// (no modulo bias). The generated value is only ever returned to the caller's
// local component state.
export interface PasswordGenOptions {
  length: number;
  sets: {
    lowercase: boolean;
    uppercase: boolean;
    digits: boolean;
    symbols: boolean;
  };
  excludeAmbiguous: boolean;
}

const LOWERCASE = 'abcdefghijklmnopqrstuvwxyz';
const UPPERCASE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
const SYMBOLS = '!@#$%^&*()-_=+[]{};:,.?';
const AMBIGUOUS = new Set('0OoIl1|`\'"');

export function buildAlphabet(options: PasswordGenOptions): string[] {
  const pools: string[] = [];
  if (options.sets.lowercase) pools.push(LOWERCASE);
  if (options.sets.uppercase) pools.push(UPPERCASE);
  if (options.sets.digits) pools.push(DIGITS);
  if (options.sets.symbols) pools.push(SYMBOLS);

  const filtered = pools
    .join('')
    .split('')
    .filter((ch) => !options.excludeAmbiguous || !AMBIGUOUS.has(ch));

  return Array.from(new Set(filtered));
}

function randomInt(maxExclusive: number): number {
  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  const buffer = new Uint32Array(1);
  let value = 0;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0] ?? 0;
  } while (value >= limit);
  return value % maxExclusive;
}

export function generatePassword(options: PasswordGenOptions): string {
  const alphabet = buildAlphabet(options);
  if (alphabet.length === 0) return '';
  const length = Math.min(64, Math.max(8, Math.round(options.length)));
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += alphabet[randomInt(alphabet.length)];
  }
  return result;
}

export function shouldExcludeAmbiguous(options: PasswordGenOptions): boolean {
  return options.excludeAmbiguous;
}
