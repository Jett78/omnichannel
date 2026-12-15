/**
 * Audit-log retention probe — pruneAuditLog() against the local
 * database (no HTTP server needed; the daily worker job calls the
 * same service).
 *
 *   npx tsx scripts/test-platform-audit-retention.ts
 *
 * Fixtures under a unique actor: a 364-day-old row (kept), a
 * 366-day-old row (deleted), and 1,100 rows older than a year so
 * the default 1,000-row batching must loop. Also proves the
 * AUDIT_RETENTION_DAYS parsing rules (override honoured, invalid /
 * below-minimum values fall back to 365). Note pruneAuditLog is
 * global by design — on a dev database it will also delete any
 * other >1-year-old audit rows, which is exactly its job.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";
import {
  getAuditRetentionDays,
  pruneAuditLog,
} from "../services/audit-retention.service";

const runId = Date.now().toString(36);
const ACTOR = `retentionprobe-${runId}@example.com`;
const DAY_MS = 24 * 60 * 60 * 1000;

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail?: string) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function fixtureCount(where: object = {}) {
  return prisma.platformAuditLog.count({ where: { actorEmail: ACTOR, ...where } });
}

async function main() {
  // ── Retention-days parsing ──────────────────────────────────────
  check("override 90 honoured", getAuditRetentionDays("90") === 90);
  check("override 730 honoured", getAuditRetentionDays(730) === 730);
  check("below minimum 10 → default 365", getAuditRetentionDays("10") === 365);
  check("garbage → default 365", getAuditRetentionDays("abc") === 365);
  check("fraction → default 365", getAuditRetentionDays("90.5") === 365);
  check("empty → default 365", getAuditRetentionDays("") === 365);

  // ── Fixtures ────────────────────────────────────────────────────
  const now = new Date();
  await prisma.platformAuditLog.createMany({
    data: [
      {
        actorEmail: ACTOR,
        action: "retention.probe",
        targetId: "kept-364d",
        createdAt: new Date(now.getTime() - 364 * DAY_MS),
      },
      {
        actorEmail: ACTOR,
        action: "retention.probe",
        targetId: "deleted-366d",
        createdAt: new Date(now.getTime() - 366 * DAY_MS),
      },
      ...Array.from({ length: 1100 }, (_, i) => ({
        actorEmail: ACTOR,
        action: "retention.probe",
        targetId: `bulk-${i}`,
        createdAt: new Date(now.getTime() - (400 + i) * DAY_MS),
      })),
    ],
  });
  check("fixtures seeded (1102)", (await fixtureCount()) === 1102);

  try {
    const result = await pruneAuditLog({ now });
    check(
      "prune reports retention 365 + cutoff ~1y ago",
      result.retentionDays === 365 &&
        Math.abs(result.cutoff.getTime() - (now.getTime() - 365 * DAY_MS)) < 1000,
    );
    check(
      "batching looped past 1000 (batches >= 2, not capped)",
      result.batches >= 2 && !result.capped,
      `batches ${result.batches}`,
    );
    check(
      "deleted at least the 1101 expired fixtures",
      result.deleted >= 1101,
      `deleted ${result.deleted}`,
    );
    check("364-day row kept", (await fixtureCount({ targetId: "kept-364d" })) === 1);
    check("366-day row deleted", (await fixtureCount({ targetId: "deleted-366d" })) === 0);
    check("all 1100 bulk rows deleted", (await fixtureCount()) === 1);

    // Second run is a no-op for fixtures; cleanup wrote no audit row.
    const again = await pruneAuditLog({ now });
    check(
      "second prune deletes nothing more (fixtures)",
      (await fixtureCount()) === 1 && again.deleted >= 0,
    );
    const selfEntries = await prisma.platformAuditLog.count({
      where: { action: { contains: "retention" }, actorEmail: { not: ACTOR } },
    });
    check("cleanup wrote no audit entry of its own", selfEntries === 0, `${selfEntries}`);

    // ── Explicit retention override prunes the kept row too ───────
    const override = await pruneAuditLog({ now, retentionDays: 90 });
    check(
      "retentionDays=90 override prunes 364-day row",
      override.retentionDays === 90 && (await fixtureCount()) === 0,
    );
  } finally {
    await prisma.platformAuditLog.deleteMany({ where: { actorEmail: ACTOR } });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
