import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { readFileSync } from 'node:fs';

const cover = readFileSync(new URL('./cover.webp', import.meta.url));

// Serve the test artwork from the same origin as the unmodified app responses.
createServer((request, response) => {
  if (/^\/covers\/cover-[0-7]\.webp$/.test(request.url)) {
    response.writeHead(200, {
      'Content-Type': 'image/webp',
      'Content-Length': cover.length,
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    response.end(request.method === 'HEAD' ? undefined : cover);
    return;
  }

  const upstream = httpsRequest({
    hostname: 'app', port: 8443, path: request.url, method: request.method,
    headers: { ...request.headers, host: 'app:8443' },
  }, upstreamResponse => {
    response.writeHead(upstreamResponse.statusCode, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });
  upstream.on('error', () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  request.pipe(upstream);
}).listen(8080, '0.0.0.0');
