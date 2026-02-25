// Data loader - Part of circular dependency demo
import { processData } from './dataProcessor';
import { fetchData } from './dataSource';

export interface DataLoadResult {
  success: boolean;
  data: unknown[];
  timestamp: number;
}

export async function loadData(endpoint: string): Promise<DataLoadResult> {
  const rawData = await fetchData(endpoint);
  const processedData = processData(rawData);
  return {
    success: true,
    data: processedData,
    timestamp: Date.now(),
  };
}

// Circular reference back to dataProcessor
export { processData, fetchData };
