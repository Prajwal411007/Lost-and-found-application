import { Request, Response, NextFunction } from 'express';
import {
  supabaseAdmin,
  getServerEnvStatus,
  formatMissingEnvMessage,
  ServerConfigError,
} from '../config/supabase.js';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email?: string;
    role?: string;
  };
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing or invalid Authorization header' });
  }

  const envStatus = getServerEnvStatus();
  if (!envStatus.configured) {
    console.error(`[Auth 503] ${formatMissingEnvMessage(envStatus)}`);
    return res.status(503).json({
      error: 'The service is temporarily unavailable. Please try again.',
      code: 'SERVICE_UNAVAILABLE',
    });
  }

  const token = authHeader.split(' ')[1];

  try {
    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);

    if (error || !user) {
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired access token' });
    }

    req.user = {
      id: user.id,
      email: user.email,
    };

    next();
  } catch (err: any) {
    if (err instanceof ServerConfigError || err?.name === 'ServerConfigError') {
      console.error(`[Auth 503] ${err.message}`);
      return res.status(503).json({
        error: 'The service is temporarily unavailable. Please try again.',
        code: 'SERVICE_UNAVAILABLE',
      });
    }
    return res.status(401).json({ error: 'Unauthorized: Authentication verification failed' });
  }
}

export async function optionalAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ') || !getServerEnvStatus().configured) {
    return next();
  }

  const token = authHeader.split(' ')[1];
  try {
    const { data: { user } } = await supabaseAdmin.auth.getUser(token);
    if (user) {
      req.user = {
        id: user.id,
        email: user.email,
      };
    }
  } catch {
    // Ignore and proceed unauthenticated
  }

  next();
}
