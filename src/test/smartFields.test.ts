import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import {
  getSmartFieldsForCategory,
  partitionSmartFields,
  sanitizePublicSmartFields,
} from '@/lib/smartFields';
import { RuleBasedMatchStrategy } from '../../server/services/matching/RuleBasedMatchStrategy.js';

const { mockFrom, mockGetUser } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockGetUser: vi.fn(),
}));

vi.mock('../../server/config/supabase.js', () => ({
  supabaseAdmin: {
    from: mockFrom,
    auth: {
      getUser: mockGetUser,
    },
  },
  isServerSupabaseConfigured: true,
  getServerEnvStatus: () => ({
    configured: true,
    supabaseUrlConfigured: true,
    serviceRoleKeyConfigured: true,
    viteSupabaseUrlConfigured: true,
    viteAnonKeyConfigured: true,
    resolvedUrlSource: 'SUPABASE_URL',
    missingVariables: [],
    placeholderVariables: [],
    usedAnonKeyAsServiceKey: false,
  }),
  formatMissingEnvMessage: () => 'ok',
  loadProjectEnv: () => null,
  ServerConfigError: class ServerConfigError extends Error {},
}));

import { app } from '../../server/app.js';

describe('Feature 4: Category-Specific Smart Fields & Privacy Boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('provides expected category-specific fields for phones, bags, keys, and pets', () => {
    const phones = getSmartFieldsForCategory('phones-electronics');
    expect(phones.fields.map((f) => f.key)).toEqual(
      expect.arrayContaining(['brand', 'model', 'color', 'case_description', 'lock_screen', 'serial_or_imei'])
    );
    expect(phones.fields.find((f) => f.key === 'serial_or_imei')?.isPrivate).toBe(true);
    expect(phones.fields.find((f) => f.key === 'lock_screen')?.isPrivate).toBe(true);

    const bags = getSmartFieldsForCategory('bags-luggage');
    expect(bags.fields.map((f) => f.key)).toEqual(expect.arrayContaining(['brand', 'color', 'size', 'contents']));

    const keys = getSmartFieldsForCategory('keys');
    expect(keys.fields.map((f) => f.key)).toEqual(expect.arrayContaining(['keychain_type', 'key_count']));

    const pets = getSmartFieldsForCategory('pets');
    expect(pets.fields.map((f) => f.key)).toEqual(expect.arrayContaining(['species', 'breed', 'collar']));
  });

  it('partitions private fields away from public smart_fields JSONB and strips them on read', () => {
    const { publicFields, privateEntries } = partitionSmartFields('phones', {
      brand: 'Samsung',
      model: 'Galaxy S24',
      color: 'Titanium Violet',
      case_description: 'Matte black Spigen case',
      lock_screen: 'Photo of sunset beach',
      serial_or_imei: '356938035643809',
    });

    expect(publicFields).toEqual({
      brand: 'Samsung',
      model: 'Galaxy S24',
      color: 'Titanium Violet',
      case_description: 'Matte black Spigen case',
    });
    expect(publicFields).not.toHaveProperty('serial_or_imei');
    expect(publicFields).not.toHaveProperty('lock_screen');
    expect(privateEntries).toHaveLength(2);
    expect(privateEntries.map((e) => e.detail_value)).toContain('356938035643809');

    const stripped = sanitizePublicSmartFields({
      breed: 'Golden Retriever',
      collar: 'Red nylon',
      microchip_id: 'MC-998877',
      serial_number: 'SN-1234',
      imei: '111222333444555',
    });
    expect(stripped).toEqual({ breed: 'Golden Retriever', collar: 'Red nylon' });
  });

  it('never leaks private smart_fields keys (serial/IMEI/lock_screen) in public GET /api/items/:id', async () => {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'items') {
        return {
          select: () => ({
            eq: () => ({
              single: () =>
                Promise.resolve({
                  data: {
                    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                    title: 'Found Black Phone',
                    type: 'found',
                    smart_fields: {
                      brand: 'Apple',
                      color: 'Black',
                      serial_or_imei: 'SECRET-IMEI-999',
                      lock_screen: 'Dog wallpaper secret',
                    },
                  },
                  error: null,
                }),
            }),
          }),
        };
      }
      return {
        select: () => ({ eq: () => ({ order: () => Promise.resolve({ data: [], error: null }) }) }),
      };
    });

    const res = await request(app).get('/api/items/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(res.status).toBe(200);
    expect(res.body.item.smart_fields).toEqual({ brand: 'Apple', color: 'Black' });
    expect(JSON.stringify(res.body)).not.toContain('SECRET-IMEI-999');
    expect(JSON.stringify(res.body)).not.toContain('Dog wallpaper secret');
  });

  it('includes category smart fields in the matching engine score & explainable breakdown', () => {
    const strategy = new RuleBasedMatchStrategy();
    const baseLost = {
      id: 'l1',
      category_id: 'pets',
      title: 'Lost dog near park',
      description: 'Friendly dog lost near park gate',
      latitude: 12.9716,
      longitude: 77.5946,
      date_occurred: '2026-12-10',
      attributes: {},
      smart_fields: { species: 'Dog', breed: 'Beagle', collar: 'Blue studded' },
    };
    const matchingFound = {
      id: 'f1',
      category_id: 'pets',
      title: 'Found dog near park',
      description: 'Found dog walking near park gate',
      latitude: 12.9716,
      longitude: 77.5946,
      date_occurred: '2026-12-10',
      attributes: {},
      smart_fields: { species: 'Dog', breed: 'Beagle', collar: 'Blue studded' },
    };
    const mismatchingFound = {
      ...matchingFound,
      id: 'f2',
      smart_fields: { species: 'Cat', breed: 'Siamese', collar: 'Pink bell' },
    };

    const hit = strategy.computeMatch(baseLost, matchingFound);
    const miss = strategy.computeMatch(baseLost, mismatchingFound);

    expect(hit.breakdown.attributes.score).toBe(1);
    expect(hit.breakdown.attributes.explanation).toContain('Beagle');
    expect(miss.breakdown.attributes.score).toBe(0);
    expect(hit.totalScore).toBeGreaterThan(miss.totalScore);
  });
});
