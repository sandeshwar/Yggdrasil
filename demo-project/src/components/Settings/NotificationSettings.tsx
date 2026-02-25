// Notification settings component
import './NotificationSettings.css';

interface NotificationSettingsProps {
  enabled: boolean;
  onToggle: () => void;
}

export function NotificationSettings({
  enabled,
  onToggle,
}: NotificationSettingsProps) {
  return (
    <div className="notification-settings">
      <label className="toggle-label">
        <input type="checkbox" checked={enabled} onChange={onToggle} />
        Enable notifications
      </label>
      {enabled && (
        <div className="notification-options">
          <label>
            <input type="checkbox" defaultChecked />
            Email notifications
          </label>
          <label>
            <input type="checkbox" defaultChecked />
            Push notifications
          </label>
          <label>
            <input type="checkbox" />
            SMS notifications
          </label>
        </div>
      )}
    </div>
  );
}
