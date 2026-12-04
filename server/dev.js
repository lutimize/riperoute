// Local dev server: static files from public/ plus the two API routes.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleStep, handleHealth } from './handler.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const port = Number(process.env.PORT || 4173);

http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url.replace(/^\/+/, '/'), 'http://x'); } catch { res.statusCode = 400; return res.end(); }
  if (url.pathname === '/api/step') return handleStep(req, res);
  if (url.pathname === '/api/health') return handleHealth(req, res);
  let rel;
  try { rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1)); } catch { res.statusCode = 400; return res.end(); }
  const file = path.join(root, rel);
  if (!file.startsWith(root + path.sep)) { res.statusCode = 403; return res.end(); }
  try {
    const data = await readFile(file);
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    res.end(data);
  } catch { res.statusCode = 404; res.end('not found'); }
}).listen(port, '127.0.0.1', () => console.log(`RipeRoute on http://127.0.0.1:${port}`));
