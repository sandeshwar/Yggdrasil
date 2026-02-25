// Settings panel component
import { useState } from 'react';
import { Card } from '../Shared/Card';
import { Input } from '../Shared/Input';
import { Button } from '../Shared/Button';
import { ThemeToggle } from './ThemeToggle';
import { NotificationSettings } from './NotificationSettings';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import type { Settings } from '../../types';
import './SettingsPanel.css';

export function SettingsPanel() {
  const [settings, setSettings] = useLocalStorage<Settings>('app-settings', {
    theme: 'light',
    notifications: true,
    autoSave: true,
    language: 'en',
  });

  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');

  const handleSave = () => {
    // Save settings logic
    console.log('Saving settings:', settings);
  };

  return (
    <div className="settings-panel">
      <h2 className="settings-title">Settings</h2>
      <div className="settings-grid">
        <Card title="Appearance" className="settings-card">
          <ThemeToggle
            theme={settings.theme}
            onToggle={(theme) =>
              setSettings({ ...settings, theme })
            }
          />
        </Card>

        <Card title="Notifications" className="settings-card">
          <NotificationSettings
            enabled={settings.notifications}
            onToggle={() =>
              setSettings({
                ...settings,
                notifications: !settings.notifications,
              })
            }
          />
        </Card>

        <Card title="Account" className="settings-card">
          <Input
            label="Email"
            type="email"
            value={email}
            onChange={setEmail}
            placeholder="your@email.com"
          />
          <Input
            label="Username"
            value={username}
            onChange={setUsername}
            placeholder="username"
          />
          <Button onClick={handleSave}>Save Changes</Button>
        </Card>

        <Card title="Preferences" className="settings-card">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={settings.autoSave}
              onChange={() =>
                setSettings({ ...settings, autoSave: !settings.autoSave })
              }
            />
            Auto-save
          </label>
        </Card>
      </div>
    </div>
  );
}
