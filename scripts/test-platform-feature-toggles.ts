/* eslint-disable @typescript-eslint/no-explicit-any -- probe script: fake provider */
/**
 * Removed plan feature toggles probe (Jeet, 2026-12-16):
 * data.export.enabled, analytics.advanced, whatsapp.templates.enabled
 * are gone from the registry/launch plans/DB rows; WhatsApp template
 * creation is ungated (works on a HARD plan with every feature off);
 * knowledge storage formats in MB, never B.
 *
 *   npx tsx scripts/test-platform-feature-toggles.ts
 * (against the seeded local rig database)
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";
import { formatBytes } from "../features/admin/plan-format";
import { encryptText } from "../lib/encryption";
import {
  ENTITLEMENT_KEYS,
  FEATURE_KEYS,
  isEntitlementKey,
} from "../lib/entitlements-registry";
import { LAUNCH_PLANS } from "../lib/plans/launch-plans";
import { whatsappConnectionService } from "../services/whatsapp-connection.service";

const REMOVED = [
  "data.export.enabled",
  "analytics.advanced",
  "whatsapp.templates.enabled",
] as const;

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

async function main() {
  for (const key of REMOVED) {
    check(`registry has no ${key}`, !isEntitlementKey(key));
    check(
      `launch plans have no ${key}`,
      LAUNCH_PLANS.every((plan) => !(key in plan.entitlements)),
    );
  }
  check(
    "feature keys are the remaining 10",
    FEATURE_KEYS.length === 10,
    FEATURE_KEYS.join(","),
  );
  check("entitlement keys total 23", ENTITLEMENT_KEYS.length === 23);

  const planRows = await prisma.planEntitlement.count({
    where: { key: { in: [...REMOVED] } },
  });
  const overrideRows = await prisma.entitlementOverride.count({
    where: { key: { in: [...REMOVED] } },
  });
  check("no PlanEntitlement rows for removed keys", planRows === 0, `${planRows}`);
  check("no EntitlementOverride rows for removed keys", overrideRows === 0, `${overrideRows}`);

  check("0 bytes formats as 0 MB", formatBytes(0) === "0 MB", formatBytes(0));
  check("10 MB limit formats as 10 MB", formatBytes(10 * 1024 ** 2) === "10 MB");
  check("half MB formats as 0.5 MB", formatBytes(512 * 1024) === "0.5 MB");
  check("2 GB formats as 2 GB", formatBytes(2 * 1024 ** 3) === "2 GB");

  // WhatsApp templates ungated: HARD subscription on a plan with no
  // feature entitlements at all still creates a template.
  const runId = Date.now().toString(36);
  const org = await prisma.organization.create({
    data: { name: `Toggle Probe ${runId}`, slug: `toggle-probe-${runId}` },
  });
  const user = await prisma.user.create({
    data: {
      name: "Toggle Probe",
      email: `toggle-probe-${runId}@example.com`,
      emailVerified: true,
    },
  });
  const workspace = await prisma.workspace.create({
    data: {
      name: "Toggle Probe WS",
      slug: `toggle-probe-ws-${runId}`,
      organizationId: org.id,
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
  });
  const plan = await prisma.plan.create({
    data: {
      code: `toggle-probe-${runId}`,
      version: 1,
      name: "Toggle Probe Plan",
      status: "PUBLISHED",
      isPublic: false,
    },
  });
  await prisma.subscription.create({
    data: {
      organizationId: org.id,
      planId: plan.id,
      status: "ACTIVE",
      billingInterval: "MONTH",
      enforcementMode: "HARD",
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * 24 * 3600 * 1000),
    },
  });
  const channel = await prisma.channel.create({
    data: {
      workspaceId: workspace.id,
      provider: "WHATSAPP",
      externalAccountId: `phone-${runId}`,
      displayName: "Toggle Probe WA",
      config: { wabaId: `waba-${runId}` },
      credential: {
        create: {
          encryptedAccessToken: encryptText("probe-token"),
          scopes: [],
        },
      },
    },
  });

  const created = await whatsappConnectionService.createTemplate(
    user.id,
    workspace.id,
    channel.id,
    {
      name: "toggle_probe_tpl",
      language: "en_US",
      category: "UTILITY",
      bodyText: "Hello {{1}}",
      bodyExamples: ["Ram"],
    } as any,
    {
      whatsapp: {
        createTemplate: async () => ({ id: "tpl-1", status: "PENDING" }),
      } as any,
    },
  );
  check(
    "template creation works with no feature toggle (HARD, empty plan)",
    created.status === "PENDING" && created.id === "tpl-1",
    JSON.stringify(created),
  );

  await prisma.subscription.deleteMany({ where: { organizationId: org.id } });
  await prisma.workspace.delete({ where: { id: workspace.id } });
  await prisma.organization.delete({ where: { id: org.id } });
  await prisma.plan.delete({ where: { id: plan.id } });
  await prisma.user.delete({ where: { id: user.id } });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
