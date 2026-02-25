// Data processor - Part of circular dependency demo
import { loadData } from './dataLoader';
import { fetchRawData } from './dataSource';

export function processData(raw: unknown[]): unknown[] {
  return raw.map((item) => transformItem(item));
}

function transformItem(item: unknown): unknown {
  // Simplified transformation
  return item;
}

// Circular reference: dataProcessor imports dataLoader
export async function refreshData(endpoint: string) {
  return loadData(endpoint);
}

// Circular reference: dataProcessor imports dataSource
export { fetchRawData as fetchData };
