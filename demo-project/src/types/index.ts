// Core type definitions
export interface User {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'user' | 'guest';
}

export interface DashboardData {
  totalUsers: number;
  activeSessions: number;
  revenue: number;
  growth: number;
}

export interface WidgetProps {
  title: string;
  value: number | string;
  trend?: 'up' | 'down' | 'neutral';
}

export interface ChartData {
  labels: string[];
  values: number[];
}

export interface Settings {
  theme: 'light' | 'dark';
  notifications: boolean;
  autoSave: boolean;
  language: string;
}

export type ViewMode = 'dashboard' | 'settings' | 'profile';

export interface ApiResponse<T> {
  data: T;
  status: number;
  message?: string;
}
