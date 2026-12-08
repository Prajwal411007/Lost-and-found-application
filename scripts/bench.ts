import dotenv from 'dotenv';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { performance } from 'perf_hooks';
import { supabaseAdmin, isServerSupabaseConfigured } from '../server/config/supabase.js';
import { app } from '../server/app.js';
import { matchingService } from '../server/services/matching/matchingService.js';
import { RuleBasedMatchStrategy } from '../server/services/matching/RuleBasedMatchStrategy.js';

dotenv.config();

const BENCH_TAG = '[BENCHMARK]';
const BENCH_EMAIL_A = 'bench_user_a@example.com';
const BENCH_EMAIL_B = 'bench_user_b@example.com';

const CITIES = [
  { city: 'Bengaluru', state: 'Karnataka', country: 'India', lat: 12.9716, lng: 77.5946 },
  { city: 'Stanford', state: 'California', country: 'United States', lat: 37.4275, lng: -122.1697 },
  { city: 'San Francisco', state: 'California', country: 'United States', lat: 37.7749, lng: -122.4194 },
  { city: 'Mumbai', state: 'Maharashtra', country: 'India', lat: 19.076, lng: 72.8777 },
  { city: 'New York', state: 'New York', country: 'United States', lat: 40.7128, lng: -74.006 },
  { city: 'London', state: 'Greater London', country: 'United Kingdom', lat: 51.5074, lng: -0.1278 },
];

const TEMPLATES = [
  { title: 'Apple iPhone 15 Pro Space Black', desc: 'Dropped smartphone with clear MagSafe case and tempered glass near transit gate.', brand: 'Apple', color: 'Black' },
  { title: 'Space Gray MacBook Pro 14 M3', desc: 'Left silver laptop inside dark neoprene sleeve at university library study hall.', brand: 'Apple', color: 'Space Gray' },
  { title: 'Fossil Brown Leather Bifold Wallet', desc: 'Leather wallet containing transit card and student ID near main cafeteria.', brand: 'Fossil', color: 'Brown' },
  { title: 'Honda Car Key Fob Blue Lanyard', desc: 'Silver key fob attached to a blue fitness lanyard along pedestrian walkway.', brand: 'Honda', color: 'Blue' },
  { title: 'Sony WH-1000XM5 Wireless Headphones', desc: 'Black over-ear noise cancelling headphones in fabric carrying case.', brand: 'Sony', color: 'Black' },
  { title: 'North Face Navy Backpack Rucksack', desc: 'Large navy blue backpack containing textbooks, charger, and steel water bottle.', brand: 'The North Face', color: 'Navy' },
];

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

function summarize(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b);
  const avg = times.reduce((s, x) => s + x, 0) / Math.max(1, times.length);
  return {
    count: times.length,
    minMs: Math.round((sorted[0] || 0) * 100) / 100,
    avgMs: Math.round(avg * 100) / 100,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: Math.round((sorted[sorted.length - 1] || 0) * 100) / 100,
  };
}

async function cleanupBenchmarkData() {
  console.log('Cleaning up temporary benchmark data...');
  // 1. Delete benchmark users first (cascades items, matches, notifications cleanly in DB)
  const { data: usersList } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
  const benchUsers = (usersList?.users || []).filter(
    (u) => u.email === BENCH_EMAIL_A || u.email === BENCH_EMAIL_B
  );
  for (const bu of benchUsers) {
    await supabaseAdmin.from('notifications').delete().eq('user_id', bu.id);
    await supabaseAdmin.auth.admin.deleteUser(bu.id);
  }

  // 2. Clean up any remaining items tagged [BENCHMARK] in chunks of 100
  let totalDeleted = 0;
  while (true) {
    const { data: batch, error: selErr } = await supabaseAdmin
      .from('items')
      .select('id')
      .eq('location_landmark', BENCH_TAG)
      .limit(100);

    if (selErr || !batch || batch.length === 0) break;

    const ids = batch.map((b) => b.id);
    await supabaseAdmin.from('matches').delete().in('lost_item_id', ids);
    await supabaseAdmin.from('matches').delete().in('found_item_id', ids);
    const { error: delErr } = await supabaseAdmin.from('items').delete().in('id', ids);
    if (delErr) break;
    totalDeleted += ids.length;
  }

  console.log(`Cleanup complete. Removed ${benchUsers.length} benchmark users (cascade) + ${totalDeleted} remaining tagged items.`);
}

async function ensureBenchUsers(): Promise<{ userA: string; userB: string }> {
  const getOrCreate = async (email: string, fullName: string) => {
    const { data: list } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
    const existing = list?.users?.find((u) => u.email === email);
    if (existing) {
      await supabaseAdmin.from('profiles').upsert({
        id: existing.id,
        email,
        full_name: fullName,
        role: 'user',
      });
      return existing.id;
    }
    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email,
      password: 'BenchTempPassword123!',
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });
    if (error || !data.user) throw new Error(`Failed creating bench user: ${error?.message}`);
    await supabaseAdmin.from('profiles').upsert({
      id: data.user.id,
      email,
      full_name: fullName,
      role: 'user',
    });
    return data.user.id;
  };

  const userA = await getOrCreate(BENCH_EMAIL_A, 'Bench User A');
  const userB = await getOrCreate(BENCH_EMAIL_B, 'Bench User B');
  return { userA, userB };
}

async function seedItems(totalCount: number, userA: string, userB: string): Promise<string[]> {
  const { data: categories, error: catErr } = await supabaseAdmin.from('categories').select('id, slug');
  if (catErr || !categories || categories.length === 0) {
    throw new Error('No categories available in database for benchmark seeding.');
  }

  const batchSize = 500;
  const totalBatches = Math.ceil(totalCount / batchSize);
  const concurrency = 4;
  const nowMs = Date.now();
  const sampleLostIds: string[] = [];

  console.log(`Seeding ${totalCount} temporary items in ${totalBatches} batches (concurrency=${concurrency})...`);
  const seedStart = performance.now();

  let completed = 0;
  for (let startBatch = 0; startBatch < totalBatches; startBatch += concurrency) {
    const batchPromises: Promise<void>[] = [];

    for (let b = startBatch; b < Math.min(totalBatches, startBatch + concurrency); b++) {
      const countInBatch = Math.min(batchSize, totalCount - b * batchSize);
      const rows: any[] = [];
      for (let i = 0; i < countInBatch; i++) {
        const globalIdx = b * batchSize + i;
        const cityInfo = CITIES[globalIdx % CITIES.length];
        const tpl = TEMPLATES[globalIdx % TEMPLATES.length];
        const cat = categories[globalIdx % categories.length];
        const isLost = Math.floor(globalIdx / CITIES.length) % 2 === 0;
        const daysAgo = globalIdx % 60;
        const dateStr = new Date(nowMs - daysAgo * 86400000).toISOString().split('T')[0];

        // Deterministic spread +- 0.08 deg (~9km) around city center
        const latOffset = (((globalIdx * 73) % 160) - 80) / 1000;
        const lngOffset = (((globalIdx * 137) % 160) - 80) / 1000;

        rows.push({
          user_id: isLost ? userA : userB,
          type: isLost ? 'lost' : 'found',
          title: `${tpl.title} #${globalIdx}`,
          description: `${tpl.desc} City ${cityInfo.city} test record.`,
          category_id: cat.id,
          status: 'open',
          location_country: cityInfo.country,
          location_state: cityInfo.state,
          location_city: cityInfo.city,
          location_landmark: BENCH_TAG,
          latitude: Math.round((cityInfo.lat + latOffset) * 1000) / 1000,
          longitude: Math.round((cityInfo.lng + lngOffset) * 1000) / 1000,
          date_occurred: dateStr,
          attributes: {
            __benchmark: true,
            brand: tpl.brand,
            color: tpl.color,
          },
        });
      }

      batchPromises.push(
        (async () => {
          for (let attempt = 0; attempt < 2; attempt++) {
            const { data, error } = await supabaseAdmin
              .from('items')
              .insert(rows)
              .select('id, type, location_city');
            if (!error) {
              if (sampleLostIds.length < 5 && data) {
                const blrLost = data.find((r) => r.type === 'lost' && r.location_city === 'Bengaluru');
                if (blrLost) sampleLostIds.push(blrLost.id);
              }
              completed += rows.length;
              return;
            }
            if (attempt === 1) throw new Error(`Seed batch failed: ${error.message}`);
            await new Promise((r) => setTimeout(r, 300));
          }
        })()
      );
    }

    await Promise.all(batchPromises);
    if (completed % 10000 === 0 || completed >= totalCount) {
      console.log(`  Seeded ${completed}/${totalCount} items...`);
    }
  }

  console.log(`Seeding finished in ${Math.round(performance.now() - seedStart)} ms.`);
  return sampleLostIds;
}

async function httpRequest(baseUrl: string, reqPath: string): Promise<{ status: number; ms: number }> {
  const start = performance.now();
  const res = await fetch(`${baseUrl}${reqPath}`);
  await res.arrayBuffer();
  return { status: res.status, ms: performance.now() - start };
}

async function main() {
  const args = process.argv.slice(2);
  const cleanOnly = args.includes('--clean-only');
  const keepData = args.includes('--keep');
  const phaseArg = args.find((a) => a.startsWith('--phase='))?.split('=')[1] || 'ad-hoc';
  const countArg = parseInt(args.find((a) => a.startsWith('--count='))?.split('=')[1] || '50000', 10);
  const outArg = args.find((a) => a.startsWith('--out='))?.split('=')[1];

  if (!isServerSupabaseConfigured) {
    console.error('Supabase server is not configured. Check .env.');
    process.exit(1);
  }

  if (cleanOnly) {
    await cleanupBenchmarkData();
    return;
  }

  // Ensure no stale benchmark data before starting
  await cleanupBenchmarkData();

  let server: http.Server | null = null;
  try {
    const { userA, userB } = await ensureBenchUsers();
    const sampleLostIds = await seedItems(countArg, userA, userB);

    // Verify exact row count
    const { count: totalDbItems } = await supabaseAdmin
      .from('items')
      .select('*', { count: 'exact', head: true });
    console.log(`Total items in database during benchmark: ${totalDbItems}`);

    // Start ephemeral Express server for API timing
    server = app.listen(0);
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const addr = server.address() as any;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Measure matching one new report
    const targetId = sampleLostIds[0];
    const matchTimes: number[] = [];
    let lastMatchResult: any = null;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      lastMatchResult = await matchingService.computeMatchesForItem(targetId);
      matchTimes.push(performance.now() - t0);
    }

    // Also measure pure strategy computeMatch on 50 candidate pairs
    const { data: targetItem } = await supabaseAdmin.from('items').select('*').eq('id', targetId).single();
    const { data: sampleCandidates } = await supabaseAdmin
      .from('items')
      .select('*')
      .eq('type', 'found')
      .eq('location_city', 'Bengaluru')
      .limit(50);

    const strategy = new RuleBasedMatchStrategy();
    const scoreStart = performance.now();
    for (const c of sampleCandidates || []) {
      strategy.computeMatch(targetItem, c);
    }
    const pureScoring50Ms = Math.round((performance.now() - scoreStart) * 100) / 100;

    // 2. Measure Browse queries (API /api/items)
    const browseTimes: number[] = [];
    for (let i = 0; i < 10; i++) {
      const r = await httpRequest(baseUrl, '/api/items?type=lost&location=Bengaluru&page=1&limit=12');
      browseTimes.push(r.ms);
    }

    // 3. Measure Map Viewport query
    // Check if /api/items/map-markers exists; measure both direct bounding-box and endpoint if available
    const probeMap = await fetch(`${baseUrl}/api/items/map-markers?minLat=12.85&maxLat=13.08&minLng=77.48&maxLng=77.72`);
    const hasMapViewportEndpoint = probeMap.status === 200;
    const mapTimes: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      if (hasMapViewportEndpoint) {
        await httpRequest(baseUrl, '/api/items/map-markers?minLat=12.85&maxLat=13.08&minLng=77.48&maxLng=77.72');
      } else {
        // Current Browse map behavior fetches items with lat/lng in Bengaluru or limit=150
        await supabaseAdmin
          .from('items')
          .select('id, type, title, latitude, longitude, date_occurred, primary_image_url, location_city, location_landmark')
          .gte('latitude', 12.85)
          .lte('latitude', 13.08)
          .gte('longitude', 77.48)
          .lte('longitude', 77.72)
          .eq('status', 'open')
          .limit(200);
      }
      mapTimes.push(performance.now() - t0);
    }

    // 4. Measure Nearby Institutions (cold/1st & warm cached)
    const instCold = await httpRequest(baseUrl, '/api/nearby-institutions?lat=12.9716&lng=77.5946&radius=2000');
    const instWarmTimes: number[] = [];
    for (let i = 0; i < 10; i++) {
      const r = await httpRequest(baseUrl, '/api/nearby-institutions?lat=12.9716&lng=77.5946&radius=2000');
      instWarmTimes.push(r.ms);
    }

    // 5. Measure API p50 and p95 across core read routes
    const apiUrls = [
      '/api/items?type=lost&location=Bengaluru&page=1&limit=12',
      '/api/campus/places',
      '/api/organizations',
      '/api/stats',
      '/api/nearby-institutions?lat=12.9716&lng=77.5946&radius=2000',
    ];
    const allApiTimes: number[] = [];
    for (let round = 0; round < 5; round++) {
      for (const u of apiUrls) {
        const r = await httpRequest(baseUrl, u);
        allApiTimes.push(r.ms);
      }
    }

    const report = {
      phase: phaseArg,
      timestamp: new Date().toISOString(),
      datasetRows: totalDbItems,
      matchNewReport: {
        ...summarize(matchTimes),
        matchesFound: lastMatchResult?.matchesFound ?? 0,
      },
      pureScoring50PairsMs: pureScoring50Ms,
      pureScoringCandidatesCount: sampleCandidates?.length ?? 0,
      browseQuery: summarize(browseTimes),
      mapViewportQuery: {
        mode: hasMapViewportEndpoint ? '/api/items/map-markers' : 'direct_supabase_bbox',
        ...summarize(mapTimes),
      },
      nearbyInstitutions: {
        coldStatus: instCold.status,
        coldMs: Math.round(instCold.ms * 100) / 100,
        warm: summarize(instWarmTimes),
      },
      overallApi: summarize(allApiTimes),
    };

    console.log('\n=== BENCHMARK REPORT ===');
    console.log(JSON.stringify(report, null, 2));

    if (outArg) {
      const dir = path.dirname(outArg);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(outArg, JSON.stringify(report, null, 2));
      console.log(`Saved report to ${outArg}`);
    }
  } finally {
    if (server) server.close();
    if (!keepData) {
      await cleanupBenchmarkData();
    } else {
      console.log('Keeping benchmark dataset (--keep specified). Run `npm run bench:clean` to remove.');
    }
  }
}

main().catch((err) => {
  console.error('Benchmark error:', err);
  process.exit(1);
});
