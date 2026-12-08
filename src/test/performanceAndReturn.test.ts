import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { RuleBasedMatchStrategy } from '../../server/services/matching/RuleBasedMatchStrategy.js';
import { extractNormalizedTokens } from '../../server/services/matching/textSimilarity.js';
import { MATCH_CONFIG } from '../../server/services/matching/matchingConfig.js';
import {
  publicCache,
  sendPublicCachedJson,
  setNoStoreHeaders,
} from '../../server/utils/cache.js';
import { enqueueMatchJob } from '../../server/services/matching/matchQueue.js';
import { app } from '../../server/app.js';

describe('Matching Engine Performance & Fast-Return Optimizations', () => {
  beforeEach(() => {
    publicCache.clear();
  });

  it('skips text scoring early when non-text factors cannot reach minimum threshold', () => {
    const strategy = new RuleBasedMatchStrategy();
    const result = strategy.computeMatch(
      {
        title: 'Unique Vintage Titanium Fountain Pen',
        description: 'Engraved with initials XY',
        category_id: 'cat-a',
        latitude: 12.97,
        longitude: 77.59,
        date_occurred: '2026-01-01',
      },
      {
        title: 'Unique Vintage Titanium Fountain Pen',
        description: 'Engraved with initials XY',
        category_id: 'cat-b',
        latitude: 40.71, // Far away (~13,000 km)
        longitude: -74.0,
        date_occurred: '2026-06-01', // Months apart
      }
    );

    expect(result.breakdown.text_similarity.score).toBe(0);
    expect(result.breakdown.text_similarity.explanation).toContain('Skipped');
    expect(result.totalScore).toBeLessThan(MATCH_CONFIG.MIN_SCORE_THRESHOLD);
  });

  it('uses precomputed normalized_tokens with exact parity to raw text extraction', () => {
    const strategy = new RuleBasedMatchStrategy();
    const lostBase = {
      title: 'Black Samsung Galaxy Smartphone',
      description: 'Lost near campus metro station',
      category_id: 'cat-electronics',
      latitude: 12.9716,
      longitude: 77.5946,
      date_occurred: '2026-11-20',
      color: 'Black',
      brand: 'Samsung',
    };
    const foundBase = {
      title: 'Black Samsung Phone Found',
      description: 'Found beside metro station exit',
      category_id: 'cat-electronics',
      latitude: 12.972,
      longitude: 77.595,
      date_occurred: '2026-11-20',
      color: 'Black',
      brand: 'Samsung',
    };

    const rawResult = strategy.computeMatch(lostBase, foundBase);

    const precomputedResult = strategy.computeMatch(
      {
        ...lostBase,
        normalized_tokens: extractNormalizedTokens(`${lostBase.title} ${lostBase.description}`),
      },
      {
        ...foundBase,
        normalized_tokens: extractNormalizedTokens(`${foundBase.title} ${foundBase.description}`),
      }
    );

    expect(precomputedResult.totalScore).toBe(rawResult.totalScore);
    expect(precomputedResult.breakdown.text_similarity.score).toBe(
      rawResult.breakdown.text_similarity.score
    );
  });

  it('applies recency & proximity bonus boost for fresh nearby pairs', () => {
    const strategy = new RuleBasedMatchStrategy();
    const closeAndFresh = strategy.computeMatch(
      {
        title: 'Blue Leather Wallet',
        description: 'Metro pass inside',
        category_id: 'cat-wallet',
        latitude: 12.9716,
        longitude: 77.5946,
        date_occurred: '2026-11-20',
        color: 'Blue',
      },
      {
        title: 'Blue Leather Wallet Found',
        description: 'With metro pass inside',
        category_id: 'cat-wallet',
        latitude: 12.973, // < 1km
        longitude: 77.595,
        date_occurred: '2026-11-20', // 0 days diff
        color: 'Blue',
      }
    );

    const sameTextFartherDate = strategy.computeMatch(
      {
        title: 'Blue Leather Wallet',
        description: 'Metro pass inside',
        category_id: 'cat-wallet',
        latitude: 12.9716,
        longitude: 77.5946,
        date_occurred: '2026-11-01',
        color: 'Blue',
      },
      {
        title: 'Blue Leather Wallet Found',
        description: 'With metro pass inside',
        category_id: 'cat-wallet',
        latitude: 12.973, // same < 1km
        longitude: 77.595,
        date_occurred: '2026-11-20', // 19 days apart -> no freshness boost
        color: 'Blue',
      }
    );

    expect(closeAndFresh.totalScore).toBeGreaterThan(sameTextFartherDate.totalScore);
    expect(closeAndFresh.tier).toBe('High');
  });
});

describe('Public Cache, ETag Validation & Private No-Store Security', () => {
  beforeEach(() => {
    publicCache.clear();
  });

  it('serves cached public payloads with ETag and 304 Not Modified on If-None-Match', async () => {
    const testApp = express();
    let computeCount = 0;

    testApp.get('/public-sample', async (req, res) => {
      await sendPublicCachedJson(req, res, {
        cacheKey: 'test:public',
        ttlMs: 30_000,
        maxAgeSeconds: 30,
        fetcher: async () => {
          computeCount += 1;
          return { hello: 'world', count: computeCount };
        },
      });
    });

    const first = await request(testApp).get('/public-sample');
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ hello: 'world', count: 1 });
    expect(first.headers['cache-control']).toContain('public');
    expect(first.headers.etag).toBeTruthy();

    // Second request uses cache (computeCount stays 1) and returns 304 when ETag matches
    const second = await request(testApp)
      .get('/public-sample')
      .set('If-None-Match', first.headers.etag);
    expect(second.status).toBe(304);
    expect(computeCount).toBe(1);
  });

  it('sets private no-store headers for user-scoped responses', async () => {
    const testApp = express();
    testApp.get('/private-sample', (_req, res) => {
      setNoStoreHeaders(res);
      res.json({ secret: true });
    });

    const res = await request(testApp).get('/private-sample');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('private');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers.pragma).toBe('no-cache');
    expect(res.headers.vary).toContain('Authorization');
  });

  it('deduplicates concurrent match job enqueue calls for the same item ID', () => {
    const first = enqueueMatchJob('00000000-0000-0000-0000-000000000999', 'item_created');
    const duplicate = enqueueMatchJob('00000000-0000-0000-0000-000000000999', 'item_updated');

    expect(first.queued).toBe(true);
    expect(first.deduplicated).toBe(false);
    expect(duplicate.queued).toBe(false);
    expect(duplicate.deduplicated).toBe(true);
  });
});

describe('API Performance Routes & Auth Guards', () => {
  it('requires viewport bounds on /api/items/map-markers when configured or returns safe payload', async () => {
    const res = await request(app).get('/api/items/map-markers');
    // Unconfigured Supabase test env returns 200 empty, configured env validates required bbox (400)
    expect([200, 400]).toContain(res.status);
  });

  it('blocks unauthenticated PATCH /api/items/:id requests', async () => {
    const res = await request(app)
      .patch('/api/items/00000000-0000-0000-0000-000000000001')
      .send({ title: 'Updated Title' });
    expect(res.status).toBe(401);
  });

  it('blocks unauthenticated POST /api/matches/sweep requests', async () => {
    const res = await request(app).post('/api/matches/sweep');
    expect(res.status).toBe(401);
  });
});
