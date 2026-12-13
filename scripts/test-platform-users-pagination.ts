/**
 * Platform users pagination + delete probe — runs against a RUNNING
 * local server plus the local database (seeded: superadmin).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-users-pagination.ts   (terminal 2)
 *
 * Proves:
 *  - GET /api/admin/users paginates server-side (20/page), search +
 *    role filter narrow server-side, platform admins excluded;
 *  - GET /api/admin/users/search caps at 10 with full total;
 *  - POST /api/admin/users/[id]/delete is password-gated, refuses
 *    self / platform admin / sole workspace owner (409), hard-deletes
 *    memberships+sessions while messages remain authorless, audits,
 *    and reports emailSent (mail failure never blocks).
 *
 * Fixtures use unique emails per run and are cleaned up.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_USERS_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const PREFIX = `pageprobe-${runId}`;
const SUPERADMIN_EMAIL = process.env.SUPERADMIN_EMAIL ?? "superadmin@gmail.com";
const SUPERADMIN_PASSWORD = process.env.SUPERADMIN_PASSWORD ?? "Superadmin@123";

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

let passed = 0;
let failed = 0;
const cleanupUserIds: string[] = [];
let cleanupOrgId: string | null = null;

function check(name: string, condition: boolean, detail?: string) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(
  method: string,
  path: string,
  cookie?: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      origin: BASE,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // HTML page — json stays null
  }
  return { status: res.status, json };
}

async function signIn(email: string, password: string) {
  await sleep(1200);
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  return { status: res.status, cookie };
}

async function main(): Promise<void> {
  console.log(`Platform users pagination probe (run ${runId}) against ${BASE}\n`);

  const admin = await signIn(SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD);
  check("seeded superadmin signs in", admin.status === 200, `status ${admin.status}`);
  const cookie = admin.cookie;
  const adminUser = await prisma.user.findUnique({
    where: { email: SUPERADMIN_EMAIL },
    select: { id: true },
  });

  // ── Fixtures: 45 regular users (mixed roles) + 1 platform admin ──
  const org = await prisma.organization.create({
    data: { name: `Page Probe Co ${runId}`, slug: `page-probe-${runId}` },
  });
  cleanupOrgId = org.id;
  const ws = await prisma.workspace.create({
    data: { name: "Page Probe WS", slug: `page-probe-ws-${runId}`, organizationId: org.id },
  });
  const roleFor = (i: number) =>
    i < 10 ? "OWNER" : i < 20 ? "ADMIN" : i < 30 ? "AGENT" : i < 40 ? "VIEWER" : null;
  const fixtureIds: string[] = [];
  for (let i = 0; i < 45; i += 1) {
    const user = await prisma.user.create({
      data: {
        name: `Page Probe ${String(i).padStart(2, "0")}`,
        email: `${PREFIX}-${String(i).padStart(2, "0")}@probe.local`,
        emailVerified: true,
      },
    });
    fixtureIds.push(user.id);
    cleanupUserIds.push(user.id);
    const role = roleFor(i);
    if (role) {
      await prisma.workspaceMember.create({
        data: { workspaceId: ws.id, userId: user.id, role },
      });
    }
  }
  const fixtureAdmin = await prisma.user.create({
    data: {
      name: "Page Probe Admin",
      email: `${PREFIX}-admin@probe.local`,
      emailVerified: true,
      isPlatformAdmin: true,
    },
  });
  cleanupUserIds.push(fixtureAdmin.id);

  // ── Server pagination ─────────────────────────────────────────────
  const page1 = await request("GET", `/api/admin/users?search=${PREFIX}&page=1`, cookie);
  check("page 1 → 200", page1.status === 200, `status ${page1.status}`);
  check("page 1 has 20 items", (page1.json?.items as unknown[])?.length === 20);
  check("total excludes platform admin (45)", page1.json?.total === 45, `got ${page1.json?.total}`);
  check("totalPages 3", page1.json?.totalPages === 3, `got ${page1.json?.totalPages}`);
  const page2 = await request("GET", `/api/admin/users?search=${PREFIX}&page=2`, cookie);
  check("page 2 has 20 items", (page2.json?.items as unknown[])?.length === 20);
  const page3 = await request("GET", `/api/admin/users?search=${PREFIX}&page=3`, cookie);
  check("page 3 has 5 items", (page3.json?.items as unknown[])?.length === 5);
  const ids1 = new Set((page1.json?.items as { id: string }[]).map((u) => u.id));
  const overlap = (page2.json?.items as { id: string }[]).some((u) => ids1.has(u.id));
  check("pages do not overlap", !overlap);
  const clamped = await request("GET", `/api/admin/users?search=${PREFIX}&page=99`, cookie);
  check("page clamps to last page", clamped.json?.page === 3, `got ${clamped.json?.page}`);
  const bigPage = await request(
    "GET",
    `/api/admin/users?search=${PREFIX}&pageSize=500`,
    cookie,
  );
  check("pageSize clamps to 100", bigPage.json?.pageSize === 100, `got ${bigPage.json?.pageSize}`);

  // ── Role filter + search narrow server-side ───────────────────────
  const owners = await request(
    "GET",
    `/api/admin/users?search=${PREFIX}&role=OWNER`,
    cookie,
  );
  check("role=OWNER total 10", owners.json?.total === 10, `got ${owners.json?.total}`);
  const viewers = await request(
    "GET",
    `/api/admin/users?search=${PREFIX}&role=VIEWER`,
    cookie,
  );
  check("role=VIEWER total 10", viewers.json?.total === 10, `got ${viewers.json?.total}`);
  const narrowed = await request(
    "GET",
    `/api/admin/users?search=${encodeURIComponent(`${PREFIX}-07@`)}`,
    cookie,
  );
  check("search narrows to 1", narrowed.json?.total === 1, `got ${narrowed.json?.total}`);

  // ── Owner-picker search endpoint ──────────────────────────────────
  const picker = await request("GET", `/api/admin/users/search?q=${PREFIX}`, cookie);
  check("picker search → 200", picker.status === 200, `status ${picker.status}`);
  check("picker caps at 10 items", (picker.json?.items as unknown[])?.length === 10);
  check(
    "picker total includes platform admin (46)",
    picker.json?.total === 46,
    `got ${picker.json?.total}`,
  );
  const pickerAnon = await request("GET", `/api/admin/users/search?q=${PREFIX}`);
  check("picker signed-out is 404", pickerAnon.status === 404, `status ${pickerAnon.status}`);
  const listAnon = await request("GET", "/api/admin/users");
  check("list signed-out is 404", listAnon.status === 404, `status ${listAnon.status}`);

  // ── Delete guards ─────────────────────────────────────────────────
  const agentId = fixtureIds[20]!;
  const soleOwnerWs = await prisma.workspace.create({
    data: {
      name: "Page Probe Sole",
      slug: `page-probe-sole-${runId}`,
      organizationId: org.id,
    },
  });
  const soleOwner = await prisma.user.create({
    data: { name: "Page Probe Sole Owner", email: `${PREFIX}-sole@probe.local`, emailVerified: true },
  });
  cleanupUserIds.push(soleOwner.id);
  await prisma.workspaceMember.create({
    data: { workspaceId: soleOwnerWs.id, userId: soleOwner.id, role: "OWNER" },
  });

  const wrongPw = await request("POST", `/api/admin/users/${agentId}/delete`, cookie, {
    password: "definitely-wrong-password",
  });
  check("delete wrong password is 403", wrongPw.status === 403, `status ${wrongPw.status}`);
  check(
    "wrong password deleted nothing",
    (await prisma.user.count({ where: { id: agentId } })) === 1,
  );

  const sole = await request("POST", `/api/admin/users/${soleOwner.id}/delete`, cookie, {
    password: SUPERADMIN_PASSWORD,
  });
  check("sole-owner delete is 409", sole.status === 409, `status ${sole.status}`);
  check(
    "sole-owner error names the workspace",
    JSON.stringify(sole.json).includes("Page Probe Sole"),
    JSON.stringify(sole.json),
  );

  const adminDelete = await request(
    "POST",
    `/api/admin/users/${fixtureAdmin.id}/delete`,
    cookie,
    { password: SUPERADMIN_PASSWORD },
  );
  check("platform-admin delete is 409", adminDelete.status === 409, `status ${adminDelete.status}`);

  const selfDelete = await request(
    "POST",
    `/api/admin/users/${adminUser?.id}/delete`,
    cookie,
    { password: SUPERADMIN_PASSWORD },
  );
  check("self delete is 409", selfDelete.status === 409, `status ${selfDelete.status}`);

  const unknown = await request("POST", "/api/admin/users/nope/delete", cookie, {
    password: SUPERADMIN_PASSWORD,
  });
  check("unknown user delete is 404", unknown.status === 404, `status ${unknown.status}`);

  // ── Delete succeeds: memberships/sessions gone, message remains ──
  await prisma.session.create({
    data: {
      userId: agentId,
      token: `probe-token-${runId}`,
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  const channel = await prisma.channel.create({
    data: {
      workspaceId: ws.id,
      provider: "WEBSITE",
      externalAccountId: `probe-${runId}`,
      displayName: "Probe channel",
    },
  });
  const contact = await prisma.contact.create({
    data: { workspaceId: ws.id, displayName: "Probe Contact" },
  });
  const conversation = await prisma.conversation.create({
    data: { workspaceId: ws.id, channelId: channel.id, contactId: contact.id, assigneeId: agentId },
  });
  const message = await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: "OUTBOUND",
      body: "probe message",
      senderType: "AGENT",
      senderUserId: agentId,
    },
  });

  const deleted = await request("POST", `/api/admin/users/${agentId}/delete`, cookie, {
    password: SUPERADMIN_PASSWORD,
  });
  check("delete agent → 200", deleted.status === 200, `status ${deleted.status}`);
  check(
    "delete response reports emailSent",
    typeof deleted.json?.emailSent === "boolean",
    `got ${JSON.stringify(deleted.json?.emailSent)}`,
  );
  check("user row gone", (await prisma.user.count({ where: { id: agentId } })) === 0);
  check(
    "memberships gone",
    (await prisma.workspaceMember.count({ where: { userId: agentId } })) === 0,
  );
  check("sessions gone", (await prisma.session.count({ where: { userId: agentId } })) === 0);
  const survivingMessage = await prisma.message.findUnique({ where: { id: message.id } });
  check(
    "message remains authorless",
    survivingMessage !== null && survivingMessage.senderUserId === null,
  );
  const survivingConversation = await prisma.conversation.findUnique({
    where: { id: conversation.id },
  });
  check(
    "conversation remains unassigned",
    survivingConversation !== null && survivingConversation.assigneeId === null,
  );
  const audit = await prisma.platformAuditLog.findFirst({
    where: { targetId: agentId, action: "user.deleted" },
  });
  check("audit user.deleted written", audit !== null);
  check(
    "audit metadata carries emailSent",
    typeof (audit?.metadata as { emailSent?: unknown } | null)?.emailSent === "boolean",
  );

  const afterDelete = await request("GET", `/api/admin/users?search=${PREFIX}`, cookie);
  // 45 fixtures + sole-owner fixture (same prefix) − deleted agent.
  check(
    "total drops after delete (46 − 1)",
    afterDelete.json?.total === 45,
    `got ${afterDelete.json?.total}`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    failed += 1;
  })
  .finally(async () => {
    if (cleanupOrgId) {
      await prisma.workspace
        .deleteMany({ where: { organizationId: cleanupOrgId } })
        .catch(() => undefined);
      await prisma.organization.delete({ where: { id: cleanupOrgId } }).catch(() => undefined);
    }
    if (cleanupUserIds.length > 0) {
      await prisma.platformAuditLog
        .deleteMany({ where: { targetId: { in: cleanupUserIds } } })
        .catch(() => undefined);
      await prisma.user
        .deleteMany({ where: { id: { in: cleanupUserIds } } })
        .catch(() => undefined);
    }
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
  });
