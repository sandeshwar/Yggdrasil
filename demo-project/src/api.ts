import { ApiResponse } from './types';

export async function fetchData(url: string): Promise<ApiResponse<any>> {
  const response = await fetch(url);
  const data = await response.json();
  return { data, status: response.status };
}

export async function postData(url: string, body: unknown): Promise<ApiResponse<any>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  return { data, status: response.status };
}
