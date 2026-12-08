import fs from 'node:fs';
import path from 'node:path';
import * as nodeModule from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Register synchronous extensionless TS resolver hook for bare `node` strip-types mode
function installTsResolveHooks(): void {
  const reg = (nodeModule as { registerHooks?: (hooks: Record<string, unknown>) => void }).registerHooks;
  if (typeof reg !== 'function') return;
  try {
    reg({
      resolve(specifier: string, context: { parentURL?: string }, nextResolve: (s: string, c: unknown) => unknown) {
        try {
          return nextResolve(specifier, context);
        } catch (err) {
          const code = (err as { code?: string })?.code;
          if (code !== 'ERR_MODULE_NOT_FOUND' || !context.parentURL?.startsWith('file://')) {
            throw err;
          }
          if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
            throw err;
          }
          const parentPath = fileURLToPath(context.parentURL);
          const baseDir = path.dirname(parentPath);
          const stripped = specifier.replace(/\.js$/, '');
          const candidates = [
            `${specifier}.ts`,
            `${specifier}.tsx`,
            `${stripped}.ts`,
            `${stripped}.tsx`,
            path.join(specifier, 'index.ts'),
            path.join(specifier, 'index.tsx'),
          ];
          for (const c of candidates) {
            const abs = path.resolve(baseDir, c);
            if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
              return nextResolve(pathToFileURL(abs).href, context);
            }
          }
          throw err;
        }
      },
    });
  } catch {
    // Ignore if already registered or running under tsx
  }
}

installTsResolveHooks();

import {
  getProbes,
  probeMissingReason,
  PendingAppError,
  cleanupRegisteredTempPaths,
} from './harness.ts';
import type { TestCase, TestResult, TierId, FeatureId, TestContext } from './harness.ts';
import { tier1CoreTests } from './tier1-core.ts';
import { tier1AppsTests } from './tier1-apps.ts';
import { tier2BoundaryTests } from './tier2-boundaries.ts';
import { tier3PairwiseTests } from './tier3-pairwise.ts';
import { tier4WorkloadTests } from './tier4-workloads.ts';
import { tier4BrowserTests } from './tier4-browser.ts';

interface CliOptions {
  strict: boolean;
  json: boolean;
  tiers: Set<TierId> | null;
  features: Set<FeatureId> | null;
  timeoutMs: number;
}

function parseCli(argv: string[]): CliOptions {
  let strict = false;
  let json = false;
  let tiers: Set<TierId> | null = null;
  let features: Set<FeatureId> | null = null;
  let timeoutMs = 45000;

  for (const arg of argv) {
    if (arg === '--strict') {
      strict = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('--tier=')) {
      const vals = arg
        .slice('--tier='.length)
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n): n is TierId => n === 1 || n === 2 || n === 3 || n === 4);
      tiers = new Set(vals);
    } else if (arg.startsWith('--feature=')) {
      const vals = arg
        .slice('--feature='.length)
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s): s is FeatureId => /^F(0[1-9]|1[0-9]|2[0-2])$/.test(s));
      features = new Set(vals);
    } else if (arg.startsWith('--timeout-ms=')) {
      const parsed = Number(arg.slice('--timeout-ms='.length));
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed;
    }
  }

  return { strict, json, tiers, features, timeoutMs };
}

async function runWithTimeout(fn: () => Promise<void> | void, timeoutMs: number, testId: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Test ${testId} timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2));
  const probes = getProbes();
  const ctx: TestContext = {
    timeoutMs: opts.timeoutMs,
    strict: opts.strict,
    probes,
  };

  const allTests: TestCase[] = [
    ...tier1CoreTests,
    ...tier1AppsTests,
    ...tier2BoundaryTests,
    ...tier3PairwiseTests,
    ...tier4WorkloadTests,
    ...tier4BrowserTests,
  ];

  const selected = allTests.filter((t) => {
    if (opts.tiers && !opts.tiers.has(t.tier)) return false;
    if (opts.features) {
      const matchesPrimary = opts.features.has(t.feature);
      const matchesAny = t.features?.some((f) => opts.features!.has(f)) ?? false;
      if (!matchesPrimary && !matchesAny) return false;
    }
    return true;
  });

  const results: TestResult[] = [];
  try {
    for (const test of selected) {
      const t0 = performance.now();
      const missingProbe = (test.requires ?? []).find((p) => !probes[p]);
      if (missingProbe) {
        results.push({
          id: test.id,
          tier: test.tier,
          feature: test.feature,
          title: test.title,
          status: 'PENDING_APP',
          durationMs: Math.round((performance.now() - t0) * 100) / 100,
          message: probeMissingReason(missingProbe),
        });
        continue;
      }

      try {
        await runWithTimeout(() => test.run(ctx), opts.timeoutMs, test.id);
        results.push({
          id: test.id,
          tier: test.tier,
          feature: test.feature,
          title: test.title,
          status: 'PASS',
          durationMs: Math.round((performance.now() - t0) * 100) / 100,
        });
      } catch (err) {
        if (err instanceof PendingAppError) {
          results.push({
            id: test.id,
            tier: test.tier,
            feature: test.feature,
            title: test.title,
            status: 'PENDING_APP',
            durationMs: Math.round((performance.now() - t0) * 100) / 100,
            message: err.message,
          });
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          results.push({
            id: test.id,
            tier: test.tier,
            feature: test.feature,
            title: test.title,
            status: 'FAIL',
            durationMs: Math.round((performance.now() - t0) * 100) / 100,
            message: msg,
          });
        }
      }
    }
  } finally {
    cleanupRegisteredTempPaths();
  }

  const counts = {
    total: results.length,
    pass: results.filter((r) => r.status === 'PASS').length,
    fail: results.filter((r) => r.status === 'FAIL').length,
    pending: results.filter((r) => r.status === 'PENDING_APP').length,
  };

  const byTier: Record<string, { total: number; pass: number; fail: number; pending: number }> = {};
  for (const tier of [1, 2, 3, 4] as const) {
    const sub = results.filter((r) => r.tier === tier);
    if (sub.length > 0) {
      byTier[`Tier ${tier}`] = {
        total: sub.length,
        pass: sub.filter((r) => r.status === 'PASS').length,
        fail: sub.filter((r) => r.status === 'FAIL').length,
        pending: sub.filter((r) => r.status === 'PENDING_APP').length,
      };
    }
  }

  const byFeature: Record<string, { total: number; pass: number; fail: number; pending: number }> = {};
  for (let i = 1; i <= 22; i++) {
    const fid = `F${String(i).padStart(2, '0')}` as FeatureId;
    const sub = results.filter((r) => r.feature === fid);
    if (sub.length > 0) {
      byFeature[fid] = {
        total: sub.length,
        pass: sub.filter((r) => r.status === 'PASS').length,
        fail: sub.filter((r) => r.status === 'FAIL').length,
        pending: sub.filter((r) => r.status === 'PENDING_APP').length,
      };
    }
  }

  if (opts.json) {
    process.stdout.write(
      JSON.stringify({ strict: opts.strict, probes, counts, byTier, byFeature, results }, null, 2) + '\n'
    );
  } else {
    console.log('=== Make It Playable E2E Test Suite ===');
    console.log('Probes:', Object.entries(probes).map(([k, v]) => `${k}=${v ? 'OK' : 'MISSING'}`).join(' | '));
    console.log('');
    for (const r of results) {
      if (r.status === 'FAIL') {
        console.log(`[FAIL]        ${r.id} (${r.feature}) - ${r.title}\n              -> ${r.message}`);
      } else if (r.status === 'PENDING_APP') {
        console.log(`[PENDING_APP] ${r.id} (${r.feature}) - ${r.title} (${r.message})`);
      } else {
        console.log(`[PASS]        ${r.id} (${r.feature}) - ${r.title}`);
      }
    }
    console.log('');
    console.log('--- Per-Tier Summary ---');
    for (const [tier, s] of Object.entries(byTier)) {
      console.log(`${tier}: total=${s.total} PASS=${s.pass} FAIL=${s.fail} PENDING_APP=${s.pending}`);
    }
    console.log('');
    console.log('--- Per-Feature Summary ---');
    for (const [f, s] of Object.entries(byFeature)) {
      console.log(`${f}: total=${s.total} PASS=${s.pass} FAIL=${s.fail} PENDING_APP=${s.pending}`);
    }
    console.log('');
    console.log(`TOTAL: ${counts.total} | PASS=${counts.pass} | FAIL=${counts.fail} | PENDING_APP=${counts.pending} | STRICT=${opts.strict}`);
  }

  if (counts.fail > 0 || (opts.strict && counts.pending > 0)) {
    process.exitCode = 1;
  } else {
    process.exitCode = 0;
  }
}

await main();
