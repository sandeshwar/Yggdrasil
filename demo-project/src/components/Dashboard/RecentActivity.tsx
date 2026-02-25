// Recent activity component
import { Card } from '../Shared/Card';
import './RecentActivity.css';

interface ActivityItem {
  id: string;
  user: string;
  action: string;
  time: string;
}

export function RecentActivity() {
  const activities: ActivityItem[] = [
    { id: '1', user: 'John', action: 'Created a new project', time: '2 min ago' },
    { id: '2', user: 'Sarah', action: 'Updated settings', time: '15 min ago' },
    { id: '3', user: 'Mike', action: 'Deleted a file', time: '1 hour ago' },
    { id: '4', user: 'Emma', action: 'Added a comment', time: '3 hours ago' },
  ];

  return (
    <Card title="Recent Activity" className="recent-activity">
      <ul className="activity-list">
        {activities.map((activity) => (
          <li key={activity.id} className="activity-item">
            <span className="activity-user">{activity.user}</span>
            <span className="activity-action">{activity.action}</span>
            <span className="activity-time">{activity.time}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
