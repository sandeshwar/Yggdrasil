export interface User {
  id: string;
  name: string;
  email: string;
}

export interface ApiResponse<T> {
  data: T;
  status: number;
}

export type UserRole = 'admin' | 'user' | 'guest';

export interface Config {
  apiUrl: string;
  timeout: number;
  retryAttempts: number;
}
