import { describe, expect, it } from 'vitest';
import { buildAlphabet, generatePassword } from './password';

describe('local password generator', () => {
  it('honours length and enabled character sets', () => {
    const options = {
      length: 24,
      sets: { lowercase: true, uppercase: false, digits: true, symbols: false },
      excludeAmbiguous: false,
    };
    const value = generatePassword(options);
    expect(value).toHaveLength(24);
    expect(value).toMatch(/^[a-z0-9]+$/);
  });

  it('excludes ambiguous characters and refuses empty character sets', () => {
    const options = {
      length: 64,
      sets: { lowercase: true, uppercase: true, digits: true, symbols: true },
      excludeAmbiguous: true,
    };
    const value = generatePassword(options);
    expect(value).toHaveLength(64);
    expect(value).not.toMatch(/[0OoIl1|]/);
    expect(buildAlphabet(options).length).toBeGreaterThan(0);
    expect(
      generatePassword({
        length: 20,
        sets: { lowercase: false, uppercase: false, digits: false, symbols: false },
        excludeAmbiguous: false,
      }),
    ).toBe('');
  });
});
