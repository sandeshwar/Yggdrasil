// Dashboard header component
import './DashboardHeader.css';

interface DashboardHeaderProps {
  title: string;
  subtitle: string;
}

export function DashboardHeader({ title, subtitle }: DashboardHeaderProps) {
  return (
    <div className="dashboard-header">
      <h2 className="dashboard-title">{title}</h2>
      <p className="dashboard-subtitle">{subtitle}</p>
    </div>
  );
}
