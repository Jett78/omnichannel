import { hashPassword } from "better-auth/crypto";

import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";
import { INTERNAL_PLAN_ID, LAUNCH_PLANS } from "../lib/plans/launch-plans";

/**
 * Seed. Creates the demo user THROUGH Better Auth's account model
 * (credential password hashed with better-auth/crypto, exactly what
 * the sign-in flow verifies) plus a demo workspace owned by them,
 * AND the platform superadmin (Phase A) so a fresh production install
 * has a way into /admin without direct database access.
 *
 * Demo login: demo@uoi.local / demo-password-123
 * Superadmin login: superadmin@gmail.com / Superadmin@123
 *   (override with SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD env vars)
 *
 * SECURITY: this repo is public, so the default superadmin password
 * is public knowledge. On any real deployment either set
 * SUPERADMIN_PASSWORD before seeding or change the password
 * immediately after first sign-in. Re-running the seed never resets
 * an existing superadmin password.
 */
const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ?? "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

async function main(): Promise<void> {
  const email = "demo@uoi.local";
  const passwordHash = await hashPassword("demo-password-123");

  const user = await prisma.user.upsert({
    where: { email },
    update: { name: "Demo Owner" },
    create: { email, name: "Demo Owner", emailVerified: true },
  });

  // Better Auth credential account: providerId "credential", accountId = user id.
  const existingAccount = await prisma.account.findFirst({
    where: { userId: user.id, providerId: "credential" },
  });
  if (existingAccount) {
    await prisma.account.update({
      where: { id: existingAccount.id },
      data: { password: passwordHash },
    });
  } else {
    await prisma.account.create({
      data: {
        userId: user.id,
        accountId: user.id,
        providerId: "credential",
        password: passwordHash,
      },
    });
  }

  // Phase B: every workspace belongs to an organization.
  const organization = await prisma.organization.upsert({
    where: { slug: "demo-workspace" },
    update: {},
    create: { name: "Demo Workspace", slug: "demo-workspace" },
  });

  const workspace = await prisma.workspace.upsert({
    where: { slug: "demo-workspace" },
    update: { organizationId: organization.id },
    create: {
      organizationId: organization.id,
      name: "Demo Workspace",
      slug: "demo-workspace",
      timezone: "Asia/Kathmandu",
    },
  });

  await prisma.workspaceMember.upsert({
    where: { workspaceId_userId: { workspaceId: workspace.id, userId: user.id } },
    update: { role: "OWNER" },
    create: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
  });

  console.log(`Seeded demo user ${user.email} in workspace ${workspace.slug}`);

  await seedLaunchPlans(organization.id);
  await seedSuperAdmin();
}

/**
 * Launch plans (Phase C) from lib/plans/launch-plans.ts — the same
 * definition the migration inserts into existing databases, so a
 * fresh install matches an upgraded one. Idempotent upserts keyed on
 * the deterministic plan ids; existing plan rows are left untouched
 * (a superadmin may have cloned/edited versions since).
 */
async function seedLaunchPlans(demoOrganizationId: string): Promise<void> {
  for (const plan of LAUNCH_PLANS) {
    const existing = await prisma.plan.findUnique({ where: { id: plan.id } });
    if (existing) continue;
    await prisma.plan.create({
      data: {
        id: plan.id,
        code: plan.code,
        version: plan.version,
        name: plan.name,
        description: plan.description,
        status: "PUBLISHED",
        trialDays: plan.trialDays,
        isPublic: plan.isPublic,
        sortOrder: plan.sortOrder,
        prices: {
          create: plan.prices.map((price) => ({
            id: `${plan.id}_price_${price.interval.toLowerCase()}`,
            currency: "NPR",
            interval: price.interval,
            amount: price.amount,
            compareAtAmount: price.compareAtAmount,
          })),
        },
        entitlements: {
          create: Object.entries(plan.entitlements).map(([key, value]) => ({
            id: `${plan.id}_${key.replace(/[^a-z0-9]+/gi, "_")}`,
            key,
            value: value as never,
          })),
        },
      },
    });
  }

  // Demo organization on the Internal plan (shadow), like the
  // migration backfill does for pre-existing organizations.
  const current = await prisma.subscription.findFirst({
    where: { organizationId: demoOrganizationId, status: { not: "CANCELLED" } },
  });
  if (!current) {
    await prisma.subscription.create({
      data: {
        id: `sub_internal_${demoOrganizationId}`,
        organizationId: demoOrganizationId,
        planId: INTERNAL_PLAN_ID,
        status: "ACTIVE",
        billingInterval: "YEAR",
        enforcementMode: "SHADOW",
        currentPeriodStart: new Date(),
      },
    });
  }
  console.log(`Seeded ${LAUNCH_PLANS.length} launch plans; demo organization on Internal (shadow)`);
}

/**
 * Platform superadmin (Phase A). Idempotent: creates the account if
 * missing, ensures the platform-admin flag, and NEVER touches an
 * existing password (so re-seeding cannot restore the known default
 * after it has been changed). Sign-in lands on /admin via the
 * platform-admin login redirect.
 */
async function seedSuperAdmin(): Promise<void> {
  const email = (process.env.SUPERADMIN_EMAIL ?? "superadmin@gmail.com").toLowerCase();
  const password = process.env.SUPERADMIN_PASSWORD ?? "Superadmin@123";
  const usingDefaultPassword = !process.env.SUPERADMIN_PASSWORD;

  const existing = await prisma.user.findUnique({ where: { email } });
  const wasAdmin = existing?.isPlatformAdmin ?? false;

  const admin = await prisma.user.upsert({
    where: { email },
    update: { isPlatformAdmin: true, emailVerified: true },
    create: {
      email,
      name: "Super Admin",
      emailVerified: true,
      isPlatformAdmin: true,
    },
  });

  const existingAccount = await prisma.account.findFirst({
    where: { userId: admin.id, providerId: "credential" },
  });
  if (!existingAccount) {
    await prisma.account.create({
      data: {
        userId: admin.id,
        accountId: admin.id,
        providerId: "credential",
        password: await hashPassword(password),
      },
    });
  }

  if (!wasAdmin) {
    await prisma.platformAuditLog.create({
      data: {
        actorEmail: "system:seed",
        action: "platform_admin.granted",
        targetType: "user",
        targetId: admin.id,
        metadata: { via: "seed", email },
      },
    });
  }

  console.log(
    `Seeded platform superadmin ${admin.email} (sign-in lands on /admin)` +
      (existingAccount
        ? " — existing password left unchanged"
        : usingDefaultPassword
          ? " — WARNING: default password in use; change it after first sign-in"
          : " — password from SUPERADMIN_PASSWORD"),
  );
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
