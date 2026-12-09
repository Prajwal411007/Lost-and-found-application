import { app } from '../server/app.js';

export default function handler(req: any, res: any) {
  try {
    // When Vercel rewrites /api/(.*) -> /api/index?__path=/api/$1, restore req.url so Express routes match
    if (typeof req.url === 'string' && req.url.startsWith('/api/index')) {
      const urlObj = new URL(req.url, 'http://localhost');
      const targetPath = urlObj.searchParams.get('__path');
      if (targetPath) {
        urlObj.searchParams.delete('__path');
        const remainingQuery = urlObj.searchParams.toString();
        const normalizedPath = targetPath.startsWith('/api/')
          ? targetPath
          : `/api/${targetPath.replace(/^\/+/, '')}`;
        req.url = remainingQuery ? `${normalizedPath}?${remainingQuery}` : normalizedPath;
      }
    }

    // If Vercel @vercel/node has already materialized req.body on the request object,
    // mark req._body = true so Express body-parser does not stall reading a drained stream.
    const bodyDesc = Object.getOwnPropertyDescriptor(req, 'body');
    if (bodyDesc && 'value' in bodyDesc && bodyDesc.value !== undefined && req._body === undefined) {
      req._body = true;
    }

    return app(req, res);
  } catch (err: any) {
    console.error('[Vercel API Handler Error]', err?.message || err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: err?.message || 'Unexpected server error',
          code: 'SERVER_HANDLER_ERROR',
        })
      );
    }
  }
}
