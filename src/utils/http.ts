const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface FetchOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
}

function isSecurityChallenge(status: number, body: string): boolean {
  if (status === 403 || status === 429 || status === 503) {
    return /vercel security checkpoint|cf-browser-verification|just a moment|challenges\.cloudflare/i.test(
      body,
    );
  }
  return false;
}

export async function fetchText(url: string, opts: FetchOptions = {}): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const maxRetries = opts.retries ?? 2;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          ...opts.headers,
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });

      const body = await res.text();
      if (isSecurityChallenge(res.status, body)) {
        throw new Error(`HTTP ${res.status}: Site returned an anti-bot security checkpoint (${url})`);
      }

      if (!res.ok) {
        const retryable = res.status >= 500 || res.status === 408;
        const err = new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
        if (!retryable || attempt === maxRetries) throw err;
        lastError = err;
      } else {
        return body;
      }
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      // Do not retry non-transient HTTP client errors or security checkpoints
      if (/HTTP 4\d\d|security checkpoint/i.test(msg) || attempt === maxRetries) {
        throw err;
      }
    }

    const backoffMs = 750 * (attempt + 1);
    await new Promise((r) => setTimeout(r, backoffMs));
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function fetchJson<T>(url: string, opts: FetchOptions = {}): Promise<T> {
  const text = await fetchText(url, {
    ...opts,
    headers: {
      Accept: 'application/json',
      ...opts.headers,
    },
  });
  return JSON.parse(text) as T;
}
