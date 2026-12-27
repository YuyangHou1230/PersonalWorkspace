import { describe, expect, it } from 'vitest';
import { compareSemver } from './updateChecker';

describe('compareSemver', () => {
  it('compares semantic versions with or without leading v', () => {
    expect(compareSemver('v0.0.2', '0.0.1')).toBeGreaterThan(0);
    expect(compareSemver('0.1.0', '0.0.9')).toBeGreaterThan(0);
    expect(compareSemver('v1.0.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareSemver('0.0.1', 'v0.0.1')).toBe(0);
    expect(compareSemver('0.0.1', '0.0.2')).toBeLessThan(0);
  });
});
