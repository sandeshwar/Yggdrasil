// Auth validator - Part of circular dependency demo
import { getAuthToken } from './authUtils';
import type { AuthState } from './authSlice';

export function validateToken(token: string | null): boolean {
  if (!token) return false;
  // Simplified validation
  return token.length > 10;
}

export function hashToken(token: string): string {
  // Simplified hashing
  return btoa(token);
}

// Circular reference: authValidator imports authUtils
export function getCurrentAuthState(): AuthState {
  const token = getAuthToken();
  return {
    isAuthenticated: validateToken(token),
    token,
    user: null,
  };
}

// Circular reference: authValidator imports authSlice
export function isValidAuthState(state: AuthState): boolean {
  return state.isAuthenticated;
}
