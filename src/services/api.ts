import { getTabItem } from '../lib/tabStorage';

const API_BASE = ((import.meta.env.VITE_API_URL as string | undefined) || '/api').replace(/\/+$/, '');
const ASSET_BASE = API_BASE.replace(/\/api\/?$/, '');

export function resolveAssetUrl(path?: string | null): string | null {
  if (!path) return null;
  if (path.startsWith('http://') || path.startsWith('https://') || path.startsWith('data:')) {
    return path;
  }
  return `${ASSET_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function getStoredToken(): string | null {
  return getTabItem('gocoolie_token');
}

export async function apiRequest<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getStoredToken();
  const isFormData = options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers,
  });

  const text = await res.text();
  let data: Record<string, unknown>;
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { error: text || 'Unexpected server response' };
  }

  if (!res.ok) {
    throw new ApiError(
      res.status,
      (data.error as string) || `Request failed (${res.status})`,
      data.code as string | undefined
    );
  }

  return data as T;
}

/**
 * Fetch a short-lived signed URL for a private worker document and open it in a new tab.
 */
export async function openProtectedDocument(docId: number): Promise<void> {
  const { url } = await apiRequest<{ url: string }>(`/documents/${docId}/signed-url`);
  const resolved = resolveAssetUrl(url);
  if (resolved) {
    window.open(resolved, '_blank', 'noopener,noreferrer');
  }
}
