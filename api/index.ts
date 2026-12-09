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
        const normalizedPath = targetPath.startsWith('/api/') ? targetPath : `/api/${targetPath.replace(/^\/+/, '')}`;
        req.url = remainingQuery ? `${normalizedPath}?${remainingQuery}` : normalizedPath;
      }
    }

    return app(req, res);
  } catch (err: any) {
    console.error('[Vercel API Handler Error]', err);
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
