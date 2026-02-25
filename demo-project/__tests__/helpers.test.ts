// Tests for helper utilities
import { describe, it, expect } from 'vitest';
import { cn, debounce, throttle, formatDate, formatNumber } from '../src/utils/helpers';

describe('cn (className utility)', () => {
  it('should join class names', () => {
    expect(cn('foo', 'bar')).toBe('foo bar');
  });

  it('should filter out falsy values', () => {
    expect(cn('foo', false, 'bar', undefined)).toBe('foo bar');
  });

  it('should handle empty input', () => {
    expect(cn()).toBe('');
  });
});

describe('debounce', () => {
  it('should delay function execution', async () => {
    let count = 0;
    const fn = debounce(() => count++, 100);
    fn();
    expect(count).toBe(0);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(count).toBe(1);
  });
});

describe('throttle', () => {
  it('should limit function execution rate', () => {
    let count = 0;
    const fn = throttle(() => count++, 100);
    fn();
    fn();
    fn();
    expect(count).toBe(1);
  });
});

describe('formatDate', () => {
  it('should format date correctly', () => {
    const date = new Date('2024-01-15');
    const result = formatDate(date);
    expect(result).toContain('Jan');
    expect(result).toContain('15');
  });
});

describe('formatNumber', () => {
  it('should format numbers with commas', () => {
    expect(formatNumber(1000)).toBe('1,000');
    expect(formatNumber(1000000)).toBe('1,000,000');
  });
});
