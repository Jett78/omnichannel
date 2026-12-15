/**
 * Boot-time platform-admin ensure probe.
 *
 *   npx tsx scripts/test-platform-ensure-admin.ts
 *
 * Runs scripts/ensure-platform-admin.ts as a subprocess (exactly how
 * the Dokploy web container runs it on boot) against the local
 * database with fixture users:
 *   - existing non-admin user → promoted, password hash unchanged
 *   - rerun → no-op, no duplicate audit entry
 *   - missing user + SUPERADMIN_PASSWORD → created, verified, admin
 *   - missing user, no env password → created with default Admin@123
 *   - SUPERADMIN_EMAIL unset → defaults to jeet.nepaltech@gmail.com
 *   - SUPERADMIN_RESET_PASSWORD=true → existing password reset
 * If BASE_URL is set (prod build on :3100), also signs in as the
 * created admin and checks /admin is reachable.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { hashPassword } from "better-auth/crypto";

import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

const execFileAsync = promisify(execFile);
const runId = Date.now().toString(36);
const EXISTING_EMAIL = `ensure-existing-${runId}@example.com`;
const CREATED_EMAIL = `ensure-created-${runId}@example.com`;
const MISSING_EMAIL = `ensure-missing-${runId}@example.com`;
const EXISTING_PASSWORD = "existing-password-123";
const CREATED_PASSWORD = "created-password-123";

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

async function runEnsure(env: Record<string, string | undefined>) {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv.SUPERADMIN_EMAIL;
  delete childEnv.SUPERADMIN_PASSWORD;
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) childEnv[key] = value;
  }
  const { stdout, stderr } = await execFileAsync(
    "npx",
    ["tsx", "scripts/ensure-platform-admin.ts"],
    { env: childEnv },
  );
  return `${stdout}\n${stderr}`;
}

async function main() {
  // Fixture: existing non-admin user with a credential password.
  const existing = await prisma.user.create({
    data: { email: EXISTING_EMAIL, name: "Existing User", emailVerified: true },
  });
  const originalHash = await hashPassword(EXISTING_PASSWORD);
  await prisma.account.create({
    data: {
      userId: existing.id,
      accountId: existing.id,
      providerId: "credential",
      password: originalHash,
    },
  });

  // 1. Existing user promoted, password untouched.
  let out = await runEnsure({
    SUPERADMIN_EMAIL: EXISTING_EMAIL,
    SUPERADMIN_PASSWORD: "should-not-be-used-123",
  });
  let user = await prisma.user.findUnique({ where: { email: EXISTING_EMAIL } });
  let account = await prisma.account.findFirst({
    where: { userId: existing.id, providerId: "credential" },
  });
  check("existing user promoted", user?.isPlatformAdmin === true);
  check("existing password hash unchanged", account?.password === originalHash);
  check("promotion logged", out.includes("Promoted existing user"));
  check("password never printed", !out.includes("should-not-be-used-123"));

  // 2. Rerun is a no-op with no second audit entry.
  out = await runEnsure({ SUPERADMIN_EMAIL: EXISTING_EMAIL });
  const auditCount = await prisma.platformAuditLog.count({
    where: {
      actorEmail: "system:boot",
      action: "platform_admin.granted",
      targetId: existing.id,
    },
  });
  check("rerun no-op logged", out.includes("already a platform admin"));
  check("exactly one audit entry", auditCount === 1, `count=${auditCount}`);

  // 3. Missing user + password → created verified admin.
  out = await runEnsure({
    SUPERADMIN_EMAIL: CREATED_EMAIL,
    SUPERADMIN_PASSWORD: CREATED_PASSWORD,
  });
  user = await prisma.user.findUnique({ where: { email: CREATED_EMAIL } });
  account = user
    ? await prisma.account.findFirst({
        where: { userId: user.id, providerId: "credential" },
      })
    : null;
  check("missing user created", Boolean(user));
  check("created user is platform admin", user?.isPlatformAdmin === true);
  check("created user email verified", user?.emailVerified === true);
  check("created credential account exists", Boolean(account?.password));
  check("created password never printed", !out.includes(CREATED_PASSWORD));

  // 4. Missing user, no env password → created with default password.
  out = await runEnsure({ SUPERADMIN_EMAIL: MISSING_EMAIL });
  user = await prisma.user.findUnique({ where: { email: MISSING_EMAIL } });
  check("missing without env password created (default)", user?.isPlatformAdmin === true);
  check("default password never printed", !out.includes("Admin@123"));

  // 5. Unset email → defaults to jeet.nepaltech@gmail.com.
  out = await runEnsure({});
  user = await prisma.user.findUnique({
    where: { email: "jeet.nepaltech@gmail.com" },
  });
  check("unset email defaults to jeet.nepaltech@gmail.com admin", user?.isPlatformAdmin === true);

  // 6. Explicit reset flag resets existing password; without it, unchanged (proven in 1).
  const beforeReset = await prisma.account.findFirst({
    where: { userId: existing.id, providerId: "credential" },
  });
  out = await runEnsure({
    SUPERADMIN_EMAIL: EXISTING_EMAIL,
    SUPERADMIN_PASSWORD: "reset-password-123",
    SUPERADMIN_RESET_PASSWORD: "true",
  });
  const afterReset = await prisma.account.findFirst({
    where: { userId: existing.id, providerId: "credential" },
  });
  check("reset flag changes password hash", afterReset?.password !== beforeReset?.password);
  check("reset password never printed", !out.includes("reset-password-123"));

  // 7. Optional HTTP: created admin can sign in and reach /admin.
  const baseUrl = process.env.BASE_URL;
  if (baseUrl) {
    const signIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ email: CREATED_EMAIL, password: CREATED_PASSWORD }),
    });
    check("created admin can sign in", signIn.ok, `status=${signIn.status}`);
    const cookie = signIn.headers.get("set-cookie") ?? "";
    const admin = await fetch(`${baseUrl}/admin`, {
      headers: { Cookie: cookie },
      redirect: "manual",
    });
    check("/admin reachable (not 404)", admin.status !== 404, `status=${admin.status}`);
  } else {
    console.log("  SKIP  HTTP sign-in checks (BASE_URL unset)");
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
