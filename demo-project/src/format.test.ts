import { formatCount } from './format';

describe('formatCount', () => {
  it('should format zero correctly', () => {
    expect(formatCount(0)).toBe('0');
  });

  it('should format positive numbers correctly', () => {
    expect(formatCount(42)).toBe('42');
  });

  it('should format negative numbers correctly', () => {
    expect(formatCount(-5)).toBe('-5');
  });
});
