// Auth utilities - Part of circular dependency demo
import { createAuthState } from './authSlice';
import { hashToken } from './authValidator';

const TOKEN_KEY = 'auth_token';

export function setAuthToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function getAuthToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function clearAuthToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

// Circular reference: authUtils imports authSlice
export function refreshAuthState() {
  return createAuthState();
}

// Circular reference: authUtils imports authValidator
export function secureToken(token: string): string {
  return hashToken(token);
}
