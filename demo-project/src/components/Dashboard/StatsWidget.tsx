// Stats widget component
import type { WidgetProps } from '../../types';
import { cn } from '../../utils';
import './StatsWidget.css';

export function StatsWidget({ title, value, trend }: WidgetProps) {
  return (
    <div className={cn('stats-widget', `stats-widget-${trend}`)}>
      <span className="stats-label">{title}</span>
      <span className="stats-value">{value}</span>
      {trend && (
        <span className={cn('stats-trend', `trend-${trend}`)}>
          {trend === 'up' && '↑'}
          {trend === 'down' && '↓'}
          {trend === 'neutral' && '→'}
        </span>
      )}
    </div>
  );
}
