// Activity chart component (simplified)
import type { ChartData } from '../../types';
import { Card } from '../Shared/Card';
import './ActivityChart.css';

export function ActivityChart() {
  const chartData: ChartData = {
    labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    values: [12, 19, 3, 5, 2, 3, 9],
  };

  const maxValue = Math.max(...chartData.values);

  return (
    <Card title="Activity Chart" className="activity-chart">
      <div className="chart-container">
        {chartData.values.map((value, index) => (
          <div key={index} className="chart-bar-wrapper">
            <div
              className="chart-bar"
              style={{ height: `${(value / maxValue) * 100}%` }}
            />
            <span className="chart-label">{chartData.labels[index]}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}
