// Session management utilities
import type { LoginResponse } from '../types/api.types';

const SESSION_KEY = 'app_session';

export function getSession(): LoginResponse | null {
  if (typeof window === 'undefined') return null;
  try {
    const item = localStorage.getItem(SESSION_KEY);
    return item ? JSON.parse(item) : null;
  } catch {
    return null;
  }
}

export function setSession(session: LoginResponse): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(SESSION_KEY);
}
