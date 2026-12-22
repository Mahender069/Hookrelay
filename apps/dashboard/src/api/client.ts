import type { ApiErrorBody } from '../types';

const apiBase = (import.meta.env.VITE_API_URL as string | undefined ?? 'http://localhost:4000/api/v1').replace(/\/$/, '');

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: ApiErrorBody['error']['details'];

  constructor(status: number, body: ApiErrorBody) {
    super(body.error.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = body.error.code;
    this.details = body.error.details;
  }
}

export async function apiRequest<T>(
  path: string,
  options: { method?: string; body?: unknown; organizationId?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const headers = new Headers({ Accept: 'application/json', 'X-Requested-With': 'hookrelay-dashboard' });
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (options.organizationId) headers.set('X-Organization-Id', options.organizationId);
  const response = await fetch(`${apiBase}${path}`, {
    method: options.method ?? 'GET',
    credentials: 'include',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  if (response.status === 204) return undefined as T;
  const body = (await response.json()) as T | ApiErrorBody;
  if (!response.ok) {
    const error = body as ApiErrorBody;
    throw new ApiError(response.status, error);
  }
  return body as T;
}

export function queryString(values: Record<string, string | number | undefined | null>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const result = params.toString();
  return result ? `?${result}` : '';
}
