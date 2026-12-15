/**
 * Boot-time platform-admin ensure (runs in the web container before
 * `npm run start`, right after `prisma migrate deploy`).
 *
 * Why: granting the FIRST platform admin normally needs a shell
 * (scripts/make-platform-admin.ts) or a full seed (demo data +
 * default password). On Dokploy/CI-CD deployments nobody may have
 * terminal access, so this gives an env-only path:
 *
 *   SUPERADMIN_EMAIL     defaults to jeet.nepaltech@gmail.com
 *   SUPERADMIN_PASSWORD  defaults to Admin@123; only used to CREATE
 *                        the account when the user does not exist yet
 *   SUPERADMIN_RESET_PASSWORD=true
 *                        also reset an EXISTING user's password to
 *                        SUPERADMIN_PASSWORD (default: never reset)
 *
 * Behaviour:
 *   - User exists      → promote isPlatformAdmin=true if needed
 *                        (audit-logged, actor "system:boot").
 *                        Password is NEVER reset or touched.
 *   - User missing +
 *     password set     → create through Better Auth's account model
 *                        (credential password hashed with
 *                        better-auth/crypto, exactly what sign-in
 *                        verifies), emailVerified=true,
 *                        isPlatformAdmin=true, audit-logged.
 *   - Existing password is NEVER reset unless
 *     SUPERADMIN_RESET_PASSWORD=true — a hardcoded reset on every
 *     boot would let anyone who reads this public repo sign in as
 *     platform admin. Change the default password after first
 *     sign-in and/or override via SUPERADMIN_PASSWORD.
 *
 * Idempotent and safe on every boot. Never prints the password.
 * Unlike prisma/seed.ts this creates NO demo user/workspace/plans.
 */
import { hashPassword } from "better-auth/crypto";

import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

async function main(): Promise<void> {
  const email = (
    process.env.SUPERADMIN_EMAIL?.trim() || "jeet.nepaltech@gmail.com"
  ).toLowerCase();
  const password = process.env.SUPERADMIN_PASSWORD || "Admin@123";
  const resetPassword = process.env.SUPERADMIN_RESET_PASSWORD === "true";

  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, isPlatformAdmin: true },
  });

  if (existing) {
    if (resetPassword) {
      const hash = await hashPassword(password);
      const account = await prisma.account.findFirst({
        where: { userId: existing.id, providerId: "credential" },
      });
      if (account) {
        await prisma.account.update({
          where: { id: account.id },
          data: { password: hash },
        });
      } else {
        await prisma.account.create({
          data: {
            userId: existing.id,
            accountId: existing.id,
            providerId: "credential",
            password: hash,
          },
        });
      }
      console.log(
        `[ensure-platform-admin] Reset password for ${existing.email} (SUPERADMIN_RESET_PASSWORD=true). Remove that env var after sign-in.`,
      );
    }
    if (existing.isPlatformAdmin) {
      console.log(
        `[ensure-platform-admin] ${existing.email} is already a platform admin — nothing to do.`,
      );
      return;
    }
    await prisma.$transaction([
      prisma.user.update({
        where: { id: existing.id },
        data: { isPlatformAdmin: true, emailVerified: true },
      }),
      prisma.platformAuditLog.create({
        data: {
          actorId: null,
          actorEmail: "system:boot",
          action: "platform_admin.granted",
          targetType: "user",
          targetId: existing.id,
          metadata: { email: existing.email, via: "ensure-platform-admin" },
        },
      }),
    ]);
    console.log(
      `[ensure-platform-admin] Promoted existing user ${existing.email} to platform admin (password ${resetPassword ? "reset per env" : "unchanged"}). Sign out and back in to land on /admin.`,
    );
    return;
  }

  const admin = await prisma.user.create({
    data: {
      email,
      name: "Super Admin",
      emailVerified: true,
      isPlatformAdmin: true,
    },
    select: { id: true, email: true },
  });
  // Better Auth credential account: providerId "credential", accountId = user id.
  await prisma.account.create({
    data: {
      userId: admin.id,
      accountId: admin.id,
      providerId: "credential",
      password: await hashPassword(password),
    },
  });
  await prisma.platformAuditLog.create({
    data: {
      actorId: null,
      actorEmail: "system:boot",
      action: "platform_admin.granted",
      targetType: "user",
      targetId: admin.id,
      metadata: { email: admin.email, via: "ensure-platform-admin", created: true },
    },
  });
  console.log(
    `[ensure-platform-admin] Created platform admin ${admin.email} (password from SUPERADMIN_PASSWORD). Sign-in lands on /admin.`,
  );
}

main()
  .catch((error: unknown) => {
    console.error("[ensure-platform-admin] failed:", error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
