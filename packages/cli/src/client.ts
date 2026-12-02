import { cleanText } from '@obsurve/core';

export interface ClientOptions { server?: string; token?: string }

let opts: ClientOptions = {};
/** Set from the global --server / --token options. */
export const setClientOptions = (o: ClientOptions) => { opts = o; };

const baseUrl = () => (opts.server ?? process.env.OBSURVE_URL ?? 'http://localhost:8080').replace(/\/+$/, '');

/** Printable form of the URL: no credentials, no control characters. */
function displayUrl(u: string): string {
  try { const x = new URL(u); x.username = ''; x.password = ''; return cleanText(x.href.replace(/\/$/, '')); } catch { return cleanText(u.replace(/\/\/[^/@]*@/, '//')); }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const url = baseUrl();
  const token = opts.token ?? process.env.OBSURVE_TOKEN;
  let res: Response;
  try {
    res = await fetch(url + path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error(`Cannot reach obsurve at ${displayUrl(url)}. Is \`loop serve\` running? (set OBSURVE_URL or --server)`);
  }
  const data: any = await res.json().catch(() => undefined);
  if (!res.ok) throw new Error(cleanText(data?.error) || `obsurve API returned HTTP ${res.status}`);
  return data as T;
}

export const apiGet = <T>(path: string) => request<T>('GET', path);
export const apiPost = <T>(path: string, body: unknown) => request<T>('POST', path, body);
