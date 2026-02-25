// Data source - Part of circular dependency demo
import { processData } from './dataProcessor';
import { loadData } from './dataLoader';

export async function fetchRawData(endpoint: string): Promise<unknown[]> {
  const response = await fetch(endpoint);
  return response.json();
}

// Circular reference: dataSource imports dataLoader
export async function fetchDataWithRefresh(endpoint: string) {
  return loadData(endpoint);
}

// Circular reference: dataSource imports dataProcessor
export async function fetchAndProcess(endpoint: string) {
  const raw = await fetchRawData(endpoint);
  return processData(raw);
}
