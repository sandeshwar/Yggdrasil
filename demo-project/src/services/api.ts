// API service layer
import type { LoginRequest, LoginResponse, FetchDashboardOptions, DashboardData, UpdateSettingsRequest } from '../types/api.types';
import { appConfig } from '../config/app.config';

const API_BASE = appConfig.api.baseUrl;

async function request<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${endpoint}`, {
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
    ...options,
  });

  if (!response.ok) {
    throw new Error(`API Error: ${response.statusText}`);
  }

  return response.json();
}

export const api = {
  // Auth endpoints
  login: (data: LoginRequest) =>
    request<LoginResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  logout: () =>
    request<{ success: boolean }>('/auth/logout', { method: 'POST' }),

  // Dashboard endpoints
  getDashboard: (options?: FetchDashboardOptions) => {
    const params = new URLSearchParams(options as Record<string, string>);
    return request<DashboardData>(`/dashboard?${params}`);
  },

  // Settings endpoints
  updateSettings: (data: UpdateSettingsRequest) =>
    request<Settings>('/settings', {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
};
