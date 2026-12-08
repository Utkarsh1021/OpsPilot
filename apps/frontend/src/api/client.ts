const ACCESS_KEY = 'opspilot_access_token';
const REFRESH_KEY = 'opspilot_refresh_token';

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

export function getStoredTokens() {
  return {
    accessToken: localStorage.getItem(ACCESS_KEY),
    refreshToken: localStorage.getItem(REFRESH_KEY)
  };
}

export function setStoredTokens(accessToken: string | null, refreshToken: string | null) {
  if (accessToken) localStorage.setItem(ACCESS_KEY, accessToken);
  else localStorage.removeItem(ACCESS_KEY);

  if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken);
  else localStorage.removeItem(REFRESH_KEY);
}

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(message: string, status: number, code = 'API_ERROR', details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let refreshingPromise: Promise<string | null> | null = null;

async function attemptTokenRefresh(): Promise<string | null> {
  const { refreshToken } = getStoredTokens();
  if (!refreshToken) return null;

  try {
    const res = await fetch(`${API_BASE}/api/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken })
    });
    if (!res.ok) {
      setStoredTokens(null, null);
      return null;
    }
    const data = await res.json();
    if (data?.accessToken && data?.refreshToken) {
      setStoredTokens(data.accessToken, data.refreshToken);
      return data.accessToken;
    }
    return null;
  } catch {
    return null;
  }
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit & { skipAuthRefresh?: boolean } = {}
): Promise<T> {
  const { skipAuthRefresh, headers: customHeaders, ...rest } = options;
  const { accessToken } = getStoredTokens();

  const headers: Record<string, string> = {
    ...(rest.body ? { 'Content-Type': 'application/json' } : {}),
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    ...(customHeaders as Record<string, string> | undefined)
  };

  let res = await fetch(`${API_BASE}${path}`, { credentials: 'include', ...rest, headers });

  if (res.status === 401 && !skipAuthRefresh && !path.startsWith('/api/auth/')) {
    if (!refreshingPromise) {
      refreshingPromise = attemptTokenRefresh().finally(() => {
        refreshingPromise = null;
      });
    }
    const nextToken = await refreshingPromise;
    if (nextToken) {
      res = await fetch(`${API_BASE}${path}`, {
        credentials: 'include',
        ...rest,
        headers: {
          ...headers,
          Authorization: `Bearer ${nextToken}`
        }
      });
    }
  }

  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const errObj = json?.error || {};
    throw new ApiError(
      errObj.message || `Request failed with HTTP ${res.status}`,
      res.status,
      errObj.code || 'HTTP_ERROR',
      errObj.details
    );
  }

  return json as T;
}
