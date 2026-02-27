import React from 'react';
import { formatDate } from '../utils/formatters';
import type { User } from '../types/user';

interface UserListProps {
  users: User[];
}

export function UserList({ users }: UserListProps): JSX.Element {
  return (
    <div>
      <h1>Users</h1>
      <ul>
        {users.map(user => (
          <li key={user.id}>
            {user.name} - Joined: {formatDate(new Date(user.joinedDate))}
          </li>
        ))}
      </ul>
    </div>
  );
}
