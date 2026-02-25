// Auth state management - Part of circular dependency demo
import { setAuthToken, getAuthToken } from './authUtils';
import { validateToken } from './authValidator';

export interface AuthState {
  isAuthenticated: boolean;
  token: string | null;
  user: { id: string; name: string } | null;
}

export function createAuthState(): AuthState {
  const token = getAuthToken();
  return {
    isAuthenticated: validateToken(token),
    token,
    user: token ? parseUserFromToken(token) : null,
  };
}

function parseUserFromToken(token: string): { id: string; name: string } {
  // Simplified token parsing
  return { id: '1', name: 'User' };
}

export { setAuthToken, getAuthToken, validateToken };
