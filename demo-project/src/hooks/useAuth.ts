// Authentication hook
import { useState, useEffect } from 'react';
import { api } from '../services/api';
import type { User } from '../types';
import { getSession, setSession, clearSession } from '../utils/session';

export function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Check for existing session
    const session = getSession();
    if (session) {
      setUser(session.user);
    }
    setLoading(false);
  }, []);

  const login = async (email: string, password: string) => {
    const response = await api.login({ email, password });
    setUser(response.user);
    setSession(response);
  };

  const logout = async () => {
    await api.logout();
    setUser(null);
    clearSession();
  };

  return { user, loading, login, logout };
}
