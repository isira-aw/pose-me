import { useSession } from './session';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The request never reached the server (cable out, server down, Wi-Fi). */
export class NetworkError extends Error {}

/**
 * Where the API lives. In a browser it is the same server that served the
 * page. In the desktop till app the server address is set on the setup screen.
 */
export function serverUrl(): string {
  const saved = localStorage.getItem('pos.serverUrl');
  if (saved) return saved.replace(/\/$/, '');
  // Inside the desktop till app the page is not served by the POS server.
  if (isDesktopShell()) return 'http://localhost:4000';
  return '';
}

export function isDesktopShell(): boolean {
  return !location.protocol.startsWith('http');
}

export function setServerUrl(url: string | null) {
  if (url) localStorage.setItem('pos.serverUrl', url.replace(/\/$/, ''));
  else localStorage.removeItem('pos.serverUrl');
}

export async function api<T = unknown>(method: string, path: string, body?: unknown, opts: { timeoutMs?: number; token?: string | null } = {}): Promise<T> {
  const { token, terminalToken } = useSession.getState();
  const authToken = opts.token === undefined ? token : opts.token;
  let res: Response;
  try {
    res = await fetch(`${serverUrl()}/api${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
        ...(terminalToken ? { 'x-terminal-token': terminalToken } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20000),
    });
  } catch (e) {
    throw new NetworkError((e as Error).message || 'Server not reachable');
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    if (res.status === 401 && authToken && !path.startsWith('/auth/')) useSession.getState().logout();
    const msg = (data as { message?: string | string[] })?.message;
    throw new ApiError(res.status, Array.isArray(msg) ? msg.join(', ') : msg || res.statusText);
  }
  return data as T;
}

export const get = <T,>(path: string) => api<T>('GET', path);
export const post = <T,>(path: string, body?: unknown) => api<T>('POST', path, body ?? {});
export const put = <T,>(path: string, body?: unknown) => api<T>('PUT', path, body ?? {});
export const del = <T,>(path: string) => api<T>('DELETE', path);

export function qs(params: Record<string, unknown>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    p.set(k, v instanceof Date ? v.toISOString() : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function errorMessage(e: unknown): string {
  if (e instanceof NetworkError) return 'Cannot reach the server. Check the network cable or Wi-Fi.';
  if (e instanceof Error) return e.message;
  return String(e);
}
