// API-specific types
import type { User, DashboardData, Settings } from './index';

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  user: User;
}

export interface FetchDashboardOptions {
  dateRange?: '7d' | '30d' | '90d';
  includeInactive?: boolean;
}

export interface UpdateSettingsRequest {
  settings: Partial<Settings>;
}

export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}
