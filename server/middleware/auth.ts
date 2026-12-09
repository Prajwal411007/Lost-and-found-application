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
    return res.status(401).json({ error: 'Unauthorized: Missing or invalid Authorization header', code: 'UNAUTHORIZED' });
  }

  const envStatus = getServerEnvStatus();
  if (!envStatus.configured) {
    const missing = [...envStatus.missingVariables, ...envStatus.placeholderVariables];
    console.error(`[Auth 503] ${formatMissingEnvMessage(envStatus)}`);
    return res.status(503).json({
      error: `Authentication service is missing required server configuration (${missing.join(', ')}). Set SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY in .env or host environment variables.`,
      code: 'SERVER_CONFIG_MISSING',
      missing,
    });
  }

  const token = authHeader.split(' ')[1];
  if (!token || token === 'undefined' || token === 'null') {
    return res.status(401).json({ error: 'Unauthorized: Missing access token', code: 'UNAUTHORIZED' });
  }

  try {
    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);

    if (error || !user) {
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired access token', code: 'INVALID_TOKEN' });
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
        error: err.message,
        code: 'SERVER_CONFIG_MISSING',
        missing: err.missingVariables || [],
      });
    }
    console.error('[Auth 401] Token verification exception:', err?.message || err);
    return res.status(401).json({ error: 'Unauthorized: Authentication verification failed', code: 'AUTH_FAILED' });
  }
}

export async function optionalAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ') || !getServerEnvStatus().configured) {
    return next();
  }

  const token = authHeader.split(' ')[1];
  if (!token || token === 'undefined' || token === 'null') {
    return next();
  }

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
