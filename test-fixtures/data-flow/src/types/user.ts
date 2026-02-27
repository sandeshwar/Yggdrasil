/**
 * User type definitions
 */

export interface User {
  id: number;
  name: string;
  email: string;
  joinedDate: string;
}

export type UserRole = 'admin' | 'user' | 'guest';

export interface UserWithRole extends User {
  role: UserRole;
}
