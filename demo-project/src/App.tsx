import { useState } from 'react';
import { Header } from './components/Shared/Header';
import { Dashboard } from './components/Dashboard/Dashboard';
import { SettingsPanel } from './components/Settings/SettingsPanel';
import { useAuth } from './hooks/useAuth';
import type { User } from './types';
import './styles/components.css';

function App() {
  const [view, setView] = useState<'dashboard' | 'settings'>('dashboard');
  const { user, loading } = useAuth();

  if (loading) {
    return <div className="loading">Loading...</div>;
  }

  return (
    <div className="app">
      <Header
        user={user}
        onViewChange={setView}
        currentView={view}
      />
      <main className="main-content">
        {view === 'dashboard' ? <Dashboard /> : <SettingsPanel />}
      </main>
    </div>
  );
}

export default App;
