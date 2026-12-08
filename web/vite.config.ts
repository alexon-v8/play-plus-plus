import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function localFetchProxyPlugin(): Plugin {
  return {
    name: 'make-it-playable-fetch-proxy',
    configureServer(server) {
      server.middlewares.use('/api/fetch', async (req, res) => {
        const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
        const target = reqUrl.searchParams.get('url')?.trim() ?? '';
        let parsed: URL;
        try {
          parsed = new URL(target);
        } catch {
          res.statusCode = 400;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'Invalid URL' }));
          return;
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          res.statusCode = 400;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'Only http/https URLs are supported' }));
          return;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        try {
          const upstream = await fetch(parsed.href, {
            redirect: 'follow',
            signal: controller.signal,
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
              Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
            },
          });
          const html = (await upstream.text()).slice(0, 2 * 1024 * 1024);
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              ok: upstream.ok,
              status: upstream.status,
              finalUrl: upstream.url || parsed.href,
              html,
              error: upstream.ok ? undefined : `HTTP ${upstream.status}`,
            }),
          );
        } catch (err) {
          res.statusCode = 502;
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        } finally {
          clearTimeout(timer);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), localFetchProxyPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
