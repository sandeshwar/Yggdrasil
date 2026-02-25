// Data fetching hook
import { useState, useEffect } from 'react';
import { api } from '../services/api';
import type { DashboardData } from '../types';

export function useData(options?: { dateRange?: '7d' | '30d' | '90d' }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        const result = await api.getDashboard({ dateRange: options?.dateRange });
        setData(result);
      } catch (err) {
        setError(err as Error);
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [options?.dateRange]);

  return { data, loading, error, refetch: () => fetchData() };
}
