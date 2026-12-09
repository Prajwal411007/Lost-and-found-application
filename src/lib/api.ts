/**
 * Central API URL builder and safe JSON fetch utilities.
 * Respects VITE_API_URL when frontend and Express backend are hosted separately,
 * and prevents raw "Unexpected token ... is not valid JSON" errors when an
 * upstream proxy/CDN returns HTML or plain text (e.g., 404 or 502).
 */

export function getApiBaseUrl(): string {
  return (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
}

export function apiUrl(path: string): string {
  if (!path.startsWith('/')) return path;
  const base = getApiBaseUrl();
  return base ? `${base}${path}` : path;
}

export interface SafeJsonResult<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

/**
 * Safely parses a fetch Response as JSON after verifying Content-Type and body.
 * Never throws raw JSON SyntaxErrors like "Unexpected token 'T'" or "'<'".
 */
export async function parseJsonSafely<T = any>(res: Response): Promise<SafeJsonResult<T>> {
  const contentType = (res.headers?.get?.('content-type') || '').toLowerCase();

  try {
    // Support mock responses in unit tests that implement .json() without .text()
    if (typeof res.text !== 'function') {
      const parsed = (await res.json()) as T;
      const errMsg =
        !res.ok && parsed && typeof parsed === 'object' && 'error' in (parsed as any)
          ? String((parsed as any).error)
          : !res.ok
          ? `Request failed (HTTP ${res.status})`
          : null;
      return { ok: res.ok, status: res.status, data: parsed, error: errMsg };
    }

    const rawText = await res.text();
    if (!rawText) {
      return {
        ok: res.ok,
        status: res.status,
        data: null,
        error: res.ok ? null : `Server returned empty response (HTTP ${res.status})`,
      };
    }

    const trimmed = rawText.trim();
    const looksLikeJson =
      contentType.includes('application/json') ||
      contentType.includes('+json') ||
      trimmed.startsWith('{') ||
      trimmed.startsWith('[');

    if (!looksLikeJson) {
      const hint =
        res.status === 404
          ? 'API endpoint is unreachable (HTTP 404). If running locally, ensure the backend server is running on port 3001. On Vercel, ensure api/ routes or VITE_API_URL are configured.'
          : `Server returned a non-JSON response (HTTP ${res.status}). Please verify the backend service is running.`;
      return {
        ok: false,
        status: res.status,
        data: null,
        error: hint,
      };
    }

    const parsed = JSON.parse(rawText) as T;
    if (!res.ok) {
      let serverMsg =
        parsed && typeof parsed === 'object' && 'error' in (parsed as any)
          ? String((parsed as any).error)
          : `Request failed (HTTP ${res.status})`;
      const details = (parsed as any)?.details;
      if (Array.isArray(details) && details.length > 0 && details[0]?.message) {
        serverMsg = `${serverMsg}: ${details.map((d: any) => (d.field ? `${d.field} — ${d.message}` : d.message)).join('; ')}`;
      }
      return { ok: false, status: res.status, data: parsed, error: serverMsg };
    }

    return { ok: true, status: res.status, data: parsed, error: null };
  } catch (err: any) {
    return {
      ok: false,
      status: res.status,
      data: null,
      error: `Unable to parse server response (HTTP ${res.status}).`,
    };
  }
}

export async function apiFetchJson<T = any>(
  path: string,
  init?: RequestInit
): Promise<SafeJsonResult<T>> {
  try {
    const res = await fetch(apiUrl(path), init);
    return await parseJsonSafely<T>(res);
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      data: null,
      error:
        err?.message === 'Failed to fetch'
          ? 'Cannot reach the matching API server. Please ensure the backend server is running.'
          : err?.message || 'Network request failed',
    };
  }
}
