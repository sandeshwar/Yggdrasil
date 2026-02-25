// Header component
import type { User } from '../../types';
import { cn } from '../../utils';
import './Header.css';

interface HeaderProps {
  user: User | null;
  currentView: 'dashboard' | 'settings';
  onViewChange: (view: 'dashboard' | 'settings') => void;
}

export function Header({ user, currentView, onViewChange }: HeaderProps) {
  return (
    <header className="header">
      <div className="header-logo">
        <img src="/logo.svg" alt="Logo" className="logo" />
        <h1>Yggdrasil Demo</h1>
      </div>
      <nav className="header-nav">
        <button
          className={cn('nav-button', currentView === 'dashboard' && 'active')}
          onClick={() => onViewChange('dashboard')}
        >
          Dashboard
        </button>
        <button
          className={cn('nav-button', currentView === 'settings' && 'active')}
          onClick={() => onViewChange('settings')}
        >
          Settings
        </button>
      </nav>
      <div className="header-user">
        {user ? <span>{user.name}</span> : <span>Guest</span>}
      </div>
    </header>
  );
}
