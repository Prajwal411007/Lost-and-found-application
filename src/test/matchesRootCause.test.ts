import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app } from '../../server/app.js';
import { parseJsonSafely, apiUrl } from '@/lib/api';
import { RuleBasedMatchStrategy } from '../../server/services/matching/RuleBasedMatchStrategy.js';
import { MATCH_CONFIG } from '../../server/services/matching/matchingConfig.js';

describe('Matches API JSON Safety & Error Handling', () => {
  it('handles Vercel plain-text 404 ("The page could not be found") without SyntaxError', async () => {
    const fakeRes = new Response('The page could not be found\n\nNOT_FOUND', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });

    const parsed = await parseJsonSafely(fakeRes);
    expect(parsed.ok).toBe(false);
    expect(parsed.status).toBe(404);
    expect(parsed.data).toBeNull();
    expect(parsed.error).toContain('HTTP 404');
    expect(parsed.error).not.toContain('Unexpected token');
  });

  it('handles HTML error pages cleanly without raw JSON parse exceptions', async () => {
    const fakeRes = new Response('<!doctype html><html><body>502 Bad Gateway</body></html>', {
      status: 502,
      headers: { 'Content-Type': 'text/html' },
    });

    const parsed = await parseJsonSafely(fakeRes);
    expect(parsed.ok).toBe(false);
    expect(parsed.status).toBe(502);
    expect(parsed.error).toContain('non-JSON response');
  });

  it('returns valid JSON for unknown /api routes instead of Express HTML 404', async () => {
    const res = await request(app).get('/api/unknown-matching-endpoint');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body).toHaveProperty('error');
  });

  it('returns valid JSON 400 when computing matches with invalid item UUID', async () => {
    const res = await request(app).post('/api/matches/compute/not-a-valid-uuid');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body.error).toContain('Invalid item ID');
  });

  it('returns valid JSON 401 on unauthenticated GET /api/matches and PATCH /dismiss', async () => {
    const getRes = await request(app).get('/api/matches');
    expect(getRes.status).toBe(401);
    expect(getRes.headers['content-type']).toContain('application/json');

    const patchRes = await request(app).patch(
      '/api/matches/00000000-0000-0000-0000-000000000001/dismiss'
    );
    expect(patchRes.status).toBe(401);
    expect(patchRes.headers['content-type']).toContain('application/json');
  });

  it('apiUrl preserves relative /api paths when VITE_API_URL is unset', () => {
    expect(apiUrl('/api/matches')).toMatch(/\/api\/matches$/);
  });
});

describe('Matching Logic for Two-Account & Pinless City Reports', () => {
  it('matches LOST and FOUND reports in the same city even without map coordinates', () => {
    const strategy = new RuleBasedMatchStrategy();
    const lost = {
      user_id: 'user-1',
      title: 'Laptop',
      description: 'Silver color HP brand laptop with red sticker',
      category_id: 'cat-laptops',
      location_country: 'India',
      location_city: 'Bengaluru',
      location_landmark: 'Konanakunte',
      latitude: null,
      longitude: null,
      date_occurred: '2026-12-09',
      attributes: { brand: 'HP', color: 'Silver' },
    };
    const found = {
      user_id: 'user-2',
      title: 'Laptop',
      description: 'Silver HP laptop found near metro station',
      category_id: 'cat-laptops',
      location_country: 'India',
      location_city: 'bengaluru ',
      location_landmark: 'Konanakunte Cross',
      latitude: null,
      longitude: null,
      date_occurred: '2026-12-09',
      attributes: { brand: 'HP', color: 'Silver' },
    };

    const result = strategy.computeMatch(lost, found);
    expect(result.breakdown.distance.score).toBeGreaterThanOrEqual(0.65);
    expect(result.totalScore).toBeGreaterThanOrEqual(MATCH_CONFIG.MIN_SCORE_THRESHOLD);
    expect(result.tier).toBe('High');
  });
});
