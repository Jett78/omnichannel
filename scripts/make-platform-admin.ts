/**
 * Grant or revoke platform-superadmin access (Phase A).
 *
 *   npx tsx scripts/make-platform-admin.ts <email>           grant
 *   npx tsx scripts/make-platform-admin.ts --revoke <email>  revoke
 *
 * This is how the FIRST platform admin is created — there is no UI for
 * it, and sign-up payloads cannot set the flag (input:false in
 * lib/auth.ts). Revoking the last remaining platform admin is refused
 * so the console can never lock itself out.
 *
 * Every change writes a PlatformAuditLog entry with actorEmail
 * "system:script" (no signed-in actor exists for a shell command) and
 * the target user as targetType "user".
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ?? "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const revoke = args.includes("--revoke");
  const email = args
    .find((arg) => !arg.startsWith("--"))
    ?.trim()
    .toLowerCase();

  if (!email) {
    console.error("Usage: npx tsx scripts/make-platform-admin.ts [--revoke] <email>");
    process.exitCode = 1;
    return;
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, name: true, isPlatformAdmin: true },
  });
  if (!user) {
    console.error(`No user found with email ${email}. Create the account first, then re-run.`);
    process.exitCode = 1;
    return;
  }

  if (!revoke) {
    if (user.isPlatformAdmin) {
      console.log(`${user.email} is already a platform admin. Nothing to do.`);
      return;
    }
    await prisma.$transaction([
      prisma.user.update({ where: { id: user.id }, data: { isPlatformAdmin: true } }),
      prisma.platformAuditLog.create({
        data: {
          actorId: null,
          actorEmail: "system:script",
          action: "platform_admin.granted",
          targetType: "user",
          targetId: user.id,
          metadata: { email: user.email, via: "scripts/make-platform-admin.ts" },
        },
      }),
    ]);
    console.log(`Granted platform admin to ${user.name} <${user.email}>.`);
    console.log(
      "They can now sign in and open /admin (sign out and back in if already signed in).",
    );
    return;
  }

  if (!user.isPlatformAdmin) {
    console.log(`${user.email} is not a platform admin. Nothing to do.`);
    return;
  }
  const adminCount = await prisma.user.count({ where: { isPlatformAdmin: true } });
  if (adminCount <= 1) {
    console.error(
      `Refusing to revoke ${user.email}: they are the last platform admin. Grant another admin first.`,
    );
    process.exitCode = 1;
    return;
  }
  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { isPlatformAdmin: false } }),
    prisma.platformAuditLog.create({
      data: {
        actorId: null,
        actorEmail: "system:script",
        action: "platform_admin.revoked",
        targetType: "user",
        targetId: user.id,
        metadata: { email: user.email, via: "scripts/make-platform-admin.ts" },
      },
    }),
  ]);
  console.log(`Revoked platform admin from ${user.name} <${user.email}>.`);
  console.log("Access ends immediately — the /admin guard re-reads the flag from the database.");
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
