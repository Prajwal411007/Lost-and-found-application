import crypto from 'crypto';
import { Request, Response } from 'express';

interface CacheEntry<T> {
  value: T;
  etag: string;
  expiresAt: number;
}

/**
 * Lightweight in-memory TTL cache strictly for public, non-personalized data.
 * Never store private user data (claims, messages, proofs, or user-scoped lists) here.
 */
class MemoryCache {
  private store = new Map<string, CacheEntry<any>>();

  public get<T>(key: string): CacheEntry<T> | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry as CacheEntry<T>;
  }

  public set<T>(key: string, value: T, ttlMs: number): CacheEntry<T> {
    const serialized = JSON.stringify(value);
    const etag = `"${crypto.createHash('sha1').update(serialized).digest('hex').slice(0, 16)}"`;
    const entry: CacheEntry<T> = {
      value,
      etag,
      expiresAt: Date.now() + ttlMs,
    };
    this.store.set(key, entry);
    return entry;
  }

  public async getOrSet<T>(
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>
  ): Promise<CacheEntry<T>> {
    const cached = this.get<T>(key);
    if (cached) return cached;
    const value = await fetcher();
    return this.set(key, value, ttlMs);
  }

  public invalidate(key: string) {
    this.store.delete(key);
  }

  public invalidatePrefix(prefix: string) {
    for (const k of this.store.keys()) {
      if (k.startsWith(prefix)) {
        this.store.delete(k);
      }
    }
  }

  public clear() {
    this.store.clear();
  }
}

export const publicCache = new MemoryCache();

/**
 * Serves public data with in-memory TTL caching, ETag validation (304),
 * and HTTP Cache-Control headers.
 */
export async function sendPublicCachedJson<T>(
  req: Request,
  res: Response,
  options: {
    cacheKey: string;
    ttlMs: number;
    maxAgeSeconds: number;
    swrSeconds?: number;
    fetcher: () => Promise<T>;
  }
) {
  const entry = await publicCache.getOrSet(options.cacheKey, options.ttlMs, options.fetcher);
  const swr = options.swrSeconds ?? options.maxAgeSeconds * 2;

  res.setHeader(
    'Cache-Control',
    `public, max-age=${options.maxAgeSeconds}, stale-while-revalidate=${swr}`
  );
  res.setHeader('ETag', entry.etag);

  const ifNoneMatch = req.headers['if-none-match'];
  if (ifNoneMatch && ifNoneMatch === entry.etag) {
    return res.status(304).end();
  }

  return res.json(entry.value);
}

/**
 * Ensures private or user-specific responses are never cached by shared proxies/CDNs.
 */
export function setNoStoreHeaders(res: Response) {
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Vary', 'Authorization');
}
