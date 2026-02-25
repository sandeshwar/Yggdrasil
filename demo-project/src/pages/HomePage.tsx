// Home page component
import { Dashboard } from '../components/Dashboard/Dashboard';
import { useAuth } from '../hooks/useAuth';
import './HomePage.css';

export function HomePage() {
  const { user } = useAuth();

  return (
    <div className="home-page">
      <div className="welcome-section">
        <h1>Welcome, {user?.name || 'Guest'}!</h1>
        <p>This is the home page of the demo application.</p>
      </div>
      <Dashboard />
    </div>
  );
}
