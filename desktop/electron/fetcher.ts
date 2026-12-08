export interface FetchPageResult {
  ok: boolean;
  html?: string;
  finalUrl?: string;
  status?: number;
  error?: string;
}

const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB cap
const FETCH_TIMEOUT_MS = 12_000;

const REALISTIC_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

export async function fetchPageHtml(rawUrl: string): Promise<FetchPageResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'Invalid URL format. Please include https:// or http://.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `Unsupported protocol "${parsed.protocol}". Only http/https URLs are supported.` };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(parsed.href, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': REALISTIC_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        finalUrl: response.url,
        error: `HTTP ${response.status} ${response.statusText || 'Error'}`,
      };
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (
      contentType &&
      !contentType.includes('text/') &&
      !contentType.includes('application/xhtml') &&
      !contentType.includes('application/xml') &&
      !contentType.includes('application/json')
    ) {
      return {
        ok: false,
        status: response.status,
        finalUrl: response.url,
        error: `Unsupported content-type "${contentType}" (expected HTML or text).`,
      };
    }

    if (!response.body) {
      const text = await response.text();
      return {
        ok: true,
        html: text.slice(0, MAX_HTML_BYTES),
        finalUrl: response.url || parsed.href,
        status: response.status,
      };
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const remaining = MAX_HTML_BYTES - totalBytes;
        if (remaining <= 0) break;
        if (value.byteLength > remaining) {
          chunks.push(value.subarray(0, remaining));
          totalBytes += remaining;
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(value);
        totalBytes += value.byteLength;
      }
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const html = new TextDecoder('utf-8', { fatal: false }).decode(merged);
    return {
      ok: true,
      html,
      finalUrl: response.url || parsed.href,
      status: response.status,
    };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.name === 'AbortError'
          ? `Request timed out after ${FETCH_TIMEOUT_MS / 1000}s`
          : err.message
        : String(err);
    return { ok: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}
