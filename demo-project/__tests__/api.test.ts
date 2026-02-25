// Tests for API service
import { describe, it, expect, vi } from 'vitest';
import { api } from '../src/services/api';

// Mock fetch
global.fetch = vi.fn();

describe('API Service', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('should make login request', async () => {
    (global.fetch as any).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ token: 'abc123', user: { id: '1', name: 'Test', role: 'user' } }),
    });

    const result = await api.login({ email: 'test@example.com', password: 'password' });
    expect(result.token).toBe('abc123');
  });

  it('should handle API errors', async () => {
    (global.fetch as any).mockResolvedValueOnce({
      ok: false,
      statusText: 'Unauthorized',
    });

    await expect(api.login({ email: 'test@example.com', password: 'wrong' }))
      .rejects.toThrow();
  });
});
