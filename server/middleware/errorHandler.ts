import { Request, Response, NextFunction } from 'express';

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
) {
  console.error('Unhandled API Error:', err);

  if (res.headersSent) {
    return next(err);
  }

  const statusCode =
    err.type === 'entity.parse.failed'
      ? 400
      : err.status || err.statusCode || 500;
  const message =
    err.type === 'entity.parse.failed'
      ? 'Invalid JSON request payload'
      : err.message || 'Internal Server Error';

  res.setHeader('Content-Type', 'application/json');
  res.status(statusCode).json({
    error: message,
    timestamp: new Date().toISOString(),
  });
}

