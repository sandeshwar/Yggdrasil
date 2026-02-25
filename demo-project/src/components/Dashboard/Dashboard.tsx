// Main Dashboard component
import { DashboardHeader } from './DashboardHeader';
import { StatsWidget } from './StatsWidget';
import { ActivityChart } from './ActivityChart';
import { RecentActivity } from './RecentActivity';
import { useData } from '../../hooks/useData';
import { Button } from '../Shared/Button';
import './Dashboard.css';

export function Dashboard() {
  const { data, loading, error, refetch } = useData();

  if (loading) return <div className="loading">Loading dashboard...</div>;
  if (error) return <div className="error">Error loading dashboard</div>;

  return (
    <div className="dashboard">
      <DashboardHeader
        title="Dashboard"
        subtitle="Welcome back! Here's what's happening."
      />
      <div className="dashboard-widgets">
        <StatsWidget title="Total Users" value={data?.totalUsers ?? 0} trend="up" />
        <StatsWidget title="Active Sessions" value={data?.activeSessions ?? 0} trend="neutral" />
        <StatsWidget title="Revenue" value={`$${data?.revenue ?? 0}`} trend="up" />
        <StatsWidget title="Growth" value={`${data?.growth ?? 0}%`} trend="down" />
      </div>
      <div className="dashboard-grid">
        <ActivityChart />
        <RecentActivity />
      </div>
      <div className="dashboard-actions">
        <Button onClick={() => refetch()}>Refresh Data</Button>
      </div>
    </div>
  );
}
