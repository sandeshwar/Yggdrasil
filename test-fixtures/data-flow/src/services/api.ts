import { formatDate } from '../utils/formatters';
import type { User } from '../types/user';

export async function fetchUsers(): Promise<User[]> {
  const response = await fetch('/api/users');
  const data = await response.json();

  // Format the dates for display
  return data.map((user: User) => ({
    ...user,
    formattedDate: formatDate(new Date(user.joinedDate))
  }));
}

export async function createUser(userData: Omit<User, 'id'>): Promise<User> {
  const response = await fetch('/api/users', {
    method: 'POST',
    body: JSON.stringify(userData)
  });
  return response.json();
}
