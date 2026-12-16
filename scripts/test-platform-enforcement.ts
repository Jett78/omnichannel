/* eslint-disable @typescript-eslint/no-explicit-any -- probe script: untyped JSON responses */
/**
 * Phase D enforcement probe — runs against a RUNNING local server
 * plus the local database (seeded: superadmin + launch plans).
 *
 *   npm run db:seed
 *   npm run build && npm run start -- -p 3100   (terminal 1)
 *   npx tsx scripts/test-platform-enforcement.ts (terminal 2)
 *
 * Base URL override: PLATFORM_ENFORCEMENT_TEST_BASE_URL
 *
 * Proves:
 *  - Starter HARD: invite beyond 2 seats → 403 PLAN_LIMIT_EXCEEDED;
 *    webhook create → 403 FEATURE_NOT_IN_PLAN; 4th channel blocked;
 *    knowledge entry beyond an override-tiny limit blocked;
 *  - same org in SHADOW: the same actions succeed (nothing blocks);
 *  - AI quota override 0 on HARD: assistant blocked before any
 *    provider call; ai_reply run recorded as skipped, no message;
 *  - lifecycle: period ended → PAST_DUE → READ_ONLY via the admin
 *    sweep API; HARD read-only blocks outbound sends while inbound
 *    widget capture continues; SOFT read-only sends fine; aged
 *    read-only → SUSPENDED; non-admin lifecycle API → 404;
 *  - history retention: 100-day-old conversation hidden on Starter
 *    HARD (90d), visible in SHADOW;
 *  - conversations/month (override limit 1, SOFT): usage counts
 *    distinct active conversations; reply in counted conversation
 *    allowed; reply reviving an old conversation blocked; inbound
 *    never blocked and its conversation becomes replyable; SHADOW
 *    allows the blocked reply;
 *  - metering columns exist and round-trip; pre-Phase-D rows null.
 *
 * Probe rows use unique names/emails per run and are cleaned up.
 */
import { readFileSync } from "node:fs";

import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../generated/prisma/client";

const BASE = process.env.PLATFORM_ENFORCEMENT_TEST_BASE_URL ?? "http://localhost:3100";
const runId = Date.now().toString(36);
const PASSWORD = "probe-password-123";

const adapter = new PrismaPg({
  connectionString:
    process.env.DATABASE_URL ?? "postgresql://uoi:uoi_password@localhost:5432/uoi?schema=public",
});
const prisma = new PrismaClient({ adapter });

let passed = 0;
let failed = 0;
const cleanupUserEmails: string[] = [];
const cleanupOrganizationIds: string[] = [];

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

async function signIn(email: string, password: string) {
  await sleep(1200); // Better Auth sign-in rate limiter
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  await res.text();
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  return { status: res.status, cookie };
}

async function request(
  method: string,
  path: string,
  cookie?: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; text: string; json: Record<string, any> | null }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await res.text();
  let json: Record<string, any> | null = null;
  try {
    json = JSON.parse(text) as Record<string, any>;
  } catch {
    // HTML page
  }
  return { status: res.status, text, json };
}

/** Org + owner (password set) + workspace + Starter subscription. */
async function makeCustomer(
  superadminCookie: string,
  starterPlanId: string,
  label: string,
) {
  const orgRes = await request("POST", "/api/admin/organizations", superadminCookie, {
    name: `Probe Enforcement ${label} ${runId}`,
  });
  const organization = orgRes.json?.organization;
  if (!organization?.id) throw new Error(`org create failed: ${orgRes.status}`);
  cleanupOrganizationIds.push(organization.id);

  const ownerEmail = `enf-${label}-owner-${runId}@test.local`;
  cleanupUserEmails.push(ownerEmail);
  const owner = await prisma.user.create({
    data: { name: `Enforcement ${label} Owner`, email: ownerEmail, emailVerified: true },
  });
  await prisma.account.create({
    data: {
      userId: owner.id,
      accountId: owner.id,
      providerId: "credential",
      password: await hashPassword(PASSWORD),
    },
  });

  const wsRes = await request(
    "POST",
    `/api/admin/organizations/${organization.id}/workspaces`,
    superadminCookie,
    { name: `Probe Enforcement ${label} WS ${runId}`, ownerUserId: owner.id },
  );
  const workspace = wsRes.json?.workspace;
  if (!workspace?.id) throw new Error(`workspace create failed: ${wsRes.status}`);

  const assign = await request("POST", "/api/admin/subscriptions", superadminCookie, {
    organizationId: organization.id,
    planId: starterPlanId,
    billingInterval: "YEAR",
  });
  const subscription = assign.json?.subscription;
  if (!subscription?.id) throw new Error(`assign failed: ${assign.status}`);

  return { organization, owner, ownerEmail, workspace, subscription };
}

async function setMode(superadminCookie: string, subscriptionId: string, mode: string) {
  const res = await request(
    "PATCH",
    `/api/admin/subscriptions/${subscriptionId}`,
    superadminCookie,
    { enforcementMode: mode },
  );
  if (res.status !== 200) throw new Error(`setMode ${mode} failed: ${res.status}`);
}

async function main(): Promise<void> {
  console.log(`Platform enforcement probe (run ${runId}) against ${BASE}\n`);

  const superadmin = await signIn("superadmin@gmail.com", "Superadmin@123");
  check("superadmin sign-in → 200", superadmin.status === 200, `got ${superadmin.status}`);

  const plansRes = await request("GET", "/api/admin/plans", superadmin.cookie);
  const starter = (plansRes.json?.plans ?? []).find(
    (p: any) => p.code === "starter" && p.version === 1,
  );
  check("starter plan exists", Boolean(starter?.id));

  // ── Starter HARD: structural blocks ────────────────────────────────
  const a = await makeCustomer(superadmin.cookie, starter.id, "a");
  check(
    "new subscription defaults to HARD (automatic enforcement)",
    a.subscription.enforcementMode === "HARD",
    `got ${a.subscription.enforcementMode}`,
  );
  const ownerA = await signIn(a.ownerEmail, PASSWORD);
  check("owner A sign-in → 200", ownerA.status === 200, `got ${ownerA.status}`);

  const invite1 = await request(
    "POST",
    `/api/workspaces/${a.workspace.id}/members`,
    ownerA.cookie,
    { email: `enf-invitee1-${runId}@test.local`, role: "AGENT" },
  );
  check(
    "HARD invite within seats (owner+pending=2) → success",
    invite1.status === 200 || invite1.status === 201,
    `got ${invite1.status}: ${invite1.text.slice(0, 160)}`,
  );
  const invite2 = await request(
    "POST",
    `/api/workspaces/${a.workspace.id}/members`,
    ownerA.cookie,
    { email: `enf-invitee2-${runId}@test.local`, role: "AGENT" },
  );
  check(
    "HARD invite beyond 2 seats → 403 PLAN_LIMIT_EXCEEDED naming Starter",
    invite2.status === 403 &&
      invite2.json?.error?.code === "PLAN_LIMIT_EXCEEDED" &&
      /Starter/.test(invite2.json?.error?.message ?? ""),
    `got ${invite2.status}: ${invite2.text.slice(0, 200)}`,
  );

  const webhook = await request(
    "POST",
    `/api/workspaces/${a.workspace.id}/webhooks`,
    ownerA.cookie,
    { name: "Probe hook", url: "https://93.184.216.34/hook", events: ["conversation.created"] },
  );
  check(
    "HARD webhook create (feature off) → 403 FEATURE_NOT_IN_PLAN",
    webhook.status === 403 && webhook.json?.error?.code === "FEATURE_NOT_IN_PLAN",
    `got ${webhook.status}: ${webhook.text.slice(0, 200)}`,
  );

  const websiteTokens: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    const ch = await request(
      "POST",
      `/api/workspaces/${a.workspace.id}/channels/website`,
      ownerA.cookie,
      { name: `Probe site ${i}` },
    );
    check(`HARD website channel ${i + 1}/3 → success`, ch.status === 200 || ch.status === 201, `got ${ch.status}`);
    const token = ch.json?.channel?.externalAccountId ?? ch.json?.externalAccountId;
    if (token) websiteTokens.push(token);
  }
  const ch4 = await request(
    "POST",
    `/api/workspaces/${a.workspace.id}/channels/website`,
    ownerA.cookie,
    { name: "Probe site 4" },
  );
  check(
    "HARD 4th channel → 403 PLAN_LIMIT_EXCEEDED",
    ch4.status === 403 && ch4.json?.error?.code === "PLAN_LIMIT_EXCEEDED",
    `got ${ch4.status}: ${ch4.text.slice(0, 200)}`,
  );

  const kbOverride = await request("POST", "/api/admin/overrides", superadmin.cookie, {
    organizationId: a.organization.id,
    key: "knowledge.entries.max",
    value: 0,
    reason: "Probe: tiny KB limit",
  });
  check("create KB override → 201", kbOverride.status === 201, `got ${kbOverride.status}`);
  const kb = await request("POST", `/api/workspaces/${a.workspace.id}/knowledge`, ownerA.cookie, {
    title: "Probe entry",
    content: "Probe content",
  });
  check(
    "HARD knowledge entry beyond override limit 0 → 403 PLAN_LIMIT_EXCEEDED",
    kb.status === 403 && kb.json?.error?.code === "PLAN_LIMIT_EXCEEDED",
    `got ${kb.status}: ${kb.text.slice(0, 200)}`,
  );

  // ── Same org in SHADOW: nothing blocks ─────────────────────────────
  await setMode(superadmin.cookie, a.subscription.id, "SHADOW");
  const inviteShadow = await request(
    "POST",
    `/api/workspaces/${a.workspace.id}/members`,
    ownerA.cookie,
    { email: `enf-invitee2-${runId}@test.local`, role: "AGENT" },
  );
  check(
    "SHADOW invite beyond seat limit → success (nothing blocked)",
    inviteShadow.status === 200 || inviteShadow.status === 201,
    `got ${inviteShadow.status}`,
  );
  const chShadow = await request(
    "POST",
    `/api/workspaces/${a.workspace.id}/channels/website`,
    ownerA.cookie,
    { name: "Probe site shadow" },
  );
  check(
    "SHADOW 4th channel → success",
    chShadow.status === 200 || chShadow.status === 201,
    `got ${chShadow.status}`,
  );
  const shadowToken =
    chShadow.json?.channel?.externalAccountId ?? chShadow.json?.externalAccountId;
  if (shadowToken) websiteTokens.push(shadowToken);

  // ── BYOK on Starter under SOFT ─────────────────────────────────────
  await setMode(superadmin.cookie, a.subscription.id, "SOFT");
  const byok = await request(
    "PUT",
    `/api/workspaces/${a.workspace.id}/ai-config`,
    ownerA.cookie,
    {
      provider: "custom",
      model: "probe-model",
      baseUrl: "https://example.com/v1",
      apiKey: "probe-byok-key",
    },
  );
  check(
    "SOFT Starter can save own AI key (BYOK enabled on Starter)",
    byok.status === 200 && byok.json?.config?.hasKey === true,
    `got ${byok.status}: ${byok.text.slice(0, 200)}`,
  );

  // ── AI quota 0 on HARD: assistant + ai_reply blocked ───────────────
  await request("POST", "/api/admin/overrides", superadmin.cookie, {
    organizationId: a.organization.id,
    key: "ai.actions.monthly",
    value: 0,
    reason: "Probe: zero AI quota",
  });
  await setMode(superadmin.cookie, a.subscription.id, "HARD");

  // Visitor conversation on the first website channel.
  const widgetToken = websiteTokens[0];
  check("website channel token captured", Boolean(widgetToken));
  const start = await request("POST", `/api/widget/${widgetToken}/conversations`, undefined, {
    name: "Probe Visitor",
  });
  const visitorToken = start.json?.visitorToken ?? start.json?.token;
  check("widget conversation started", start.status === 201 && Boolean(visitorToken), `got ${start.status}`);
  const inbound = await request(
    "POST",
    `/api/widget/${widgetToken}/messages`,
    undefined,
    { content: "Hello, I need help with my order" },
    { "x-visitor-token": visitorToken },
  );
  check("widget inbound captured", inbound.status === 201, `got ${inbound.status}`);

  const conversation = await prisma.conversation.findFirst({
    where: { workspaceId: a.workspace.id },
    orderBy: { createdAt: "desc" },
  });
  if (!conversation) throw new Error("conversation fixture missing");

  const ai = await request(
    "POST",
    `/api/workspaces/${a.workspace.id}/conversations/${conversation.id}/ai`,
    ownerA.cookie,
    { action: "suggest" },
  );
  check(
    "HARD AI assistant with quota 0 → 403 PLAN_LIMIT_EXCEEDED (before provider)",
    ai.status === 403 && ai.json?.error?.code === "PLAN_LIMIT_EXCEEDED",
    `got ${ai.status}: ${ai.text.slice(0, 200)}`,
  );

  const rule = await prisma.automationRule.create({
    data: {
      workspaceId: a.workspace.id,
      name: `Probe AI reply ${runId}`,
      trigger: "message.created",
      actions: [{ type: "ai_reply" }] as object[],
      enabled: true,
      createdById: a.owner.id,
    },
  });
  const outboundBefore = await prisma.message.count({
    where: { conversationId: conversation.id, direction: "OUTBOUND" },
  });
  const inbound2 = await request(
    "POST",
    `/api/widget/${widgetToken}/messages`,
    undefined,
    { content: "Any update on my order?" },
    { "x-visitor-token": visitorToken },
  );
  check("second widget inbound captured", inbound2.status === 201, `got ${inbound2.status}`);
  // Automation runs inside ingest; give it a moment to record.
  await sleep(1500);
  const run = await prisma.automationRun.findFirst({
    where: { ruleId: rule.id },
    orderBy: { createdAt: "desc" },
  });
  const runResults = (run?.results as { type: string; ok: boolean; detail: string }[]) ?? [];
  const outboundAfter = await prisma.message.count({
    where: { conversationId: conversation.id, direction: "OUTBOUND" },
  });
  check(
    "HARD ai_reply quota 0 → run recorded as skipped with plan reason, no message sent",
    runResults.some((r) => r.type === "ai_reply" && /Skipped/.test(r.detail)) &&
      outboundAfter === outboundBefore,
    JSON.stringify(runResults),
  );

  // ── History retention ──────────────────────────────────────────────
  const oldContact = await prisma.contact.create({
    data: { workspaceId: a.workspace.id, displayName: "Old Probe Contact" },
  });
  const anyChannel = await prisma.channel.findFirst({
    where: { workspaceId: a.workspace.id, provider: "WEBSITE" },
  });
  if (!anyChannel) throw new Error("website channel fixture missing");
  const oldConversation = await prisma.conversation.create({
    data: {
      workspaceId: a.workspace.id,
      channelId: anyChannel.id,
      contactId: oldContact.id,
      status: "OPEN",
      lastMessageAt: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000),
    },
  });
  const listHard = await request(
    "GET",
    `/api/workspaces/${a.workspace.id}/conversations?limit=100`,
    ownerA.cookie,
  );
  const hardIds = (listHard.json?.items ?? []).map((i: any) => i.id);
  check(
    "HARD Starter 90d retention hides 100-day-old conversation, recent visible",
    !hardIds.includes(oldConversation.id) && hardIds.includes(conversation.id),
    `items=${hardIds.length}`,
  );
  await setMode(superadmin.cookie, a.subscription.id, "SHADOW");
  const listShadow = await request(
    "GET",
    `/api/workspaces/${a.workspace.id}/conversations?limit=100`,
    ownerA.cookie,
  );
  const shadowIds = (listShadow.json?.items ?? []).map((i: any) => i.id);
  check(
    "SHADOW retention does not filter (old conversation visible)",
    shadowIds.includes(oldConversation.id),
  );

  // ── Conversations/month limit (override 1, SOFT) ───────────────────
  await request("POST", "/api/admin/overrides", superadmin.cookie, {
    organizationId: a.organization.id,
    key: "conversations.monthly.max",
    value: 1,
    reason: "Probe: one conversation per month",
  });
  await setMode(superadmin.cookie, a.subscription.id, "SOFT");
  const usageRes = await request("GET", "/api/admin/usage?pageSize=100", superadmin.cookie);
  const usageRow = (usageRes.json?.items ?? [])
    .find?.((r: any) => r.organization?.id === a.organization.id);
  check(
    "usage counts 1 distinct active conversation this month (old one excluded)",
    usageRow?.usage?.byKey?.["conversations.monthly.max"] === 1 &&
      usageRow?.usage?.conversationsThisMonth === 1,
    JSON.stringify(usageRow?.usage?.byKey ?? usageRes.text.slice(0, 200)),
  );
  const replyCounted = await request(
    "POST",
    `/api/workspaces/${a.workspace.id}/conversations/${conversation.id}/messages`,
    ownerA.cookie,
    { content: "Reply inside counted conversation" },
  );
  check(
    "SOFT reply in already-counted conversation → allowed at limit",
    replyCounted.status === 200 || replyCounted.status === 201,
    `got ${replyCounted.status}: ${replyCounted.text.slice(0, 160)}`,
  );
  const replyOld = await request(
    "POST",
    `/api/workspaces/${a.workspace.id}/conversations/${oldConversation.id}/messages`,
    ownerA.cookie,
    { content: "Reviving old conversation" },
  );
  check(
    "SOFT reply reviving old conversation beyond limit → 403 PLAN_LIMIT_EXCEEDED",
    replyOld.status === 403 && replyOld.json?.error?.code === "PLAN_LIMIT_EXCEEDED",
    `got ${replyOld.status}: ${replyOld.text.slice(0, 200)}`,
  );
  const start2 = await request("POST", `/api/widget/${widgetToken}/conversations`, undefined, {
    name: "Probe Visitor Two",
  });
  const visitor2Token = start2.json?.visitorToken ?? start2.json?.token;
  const inboundNew = await request(
    "POST",
    `/api/widget/${widgetToken}/messages`,
    undefined,
    { content: "New customer, first message" },
    { "x-visitor-token": visitor2Token },
  );
  check(
    "inbound never blocked at conversation limit → captured",
    inboundNew.status === 201,
    `got ${inboundNew.status}: ${inboundNew.text.slice(0, 160)}`,
  );
  const newConversation = await prisma.conversation.findFirst({
    where: { workspaceId: a.workspace.id, id: { notIn: [conversation.id, oldConversation.id] } },
    orderBy: { createdAt: "desc" },
  });
  const replyNew = newConversation
    ? await request(
        "POST",
        `/api/workspaces/${a.workspace.id}/conversations/${newConversation.id}/messages`,
        ownerA.cookie,
        { content: "Welcome! Replying to your first message" },
      )
    : null;
  check(
    "reply to inbound-counted conversation → allowed (customer-initiated)",
    Boolean(replyNew && (replyNew.status === 200 || replyNew.status === 201)),
    `got ${replyNew?.status}: ${replyNew?.text.slice(0, 160)}`,
  );
  await setMode(superadmin.cookie, a.subscription.id, "SHADOW");
  const replyOldShadow = await request(
    "POST",
    `/api/workspaces/${a.workspace.id}/conversations/${oldConversation.id}/messages`,
    ownerA.cookie,
    { content: "Reviving old conversation in shadow" },
  );
  check(
    "SHADOW reply beyond conversation limit → allowed (log only)",
    replyOldShadow.status === 200 || replyOldShadow.status === 201,
    `got ${replyOldShadow.status}: ${replyOldShadow.text.slice(0, 160)}`,
  );

  // ── Lifecycle ──────────────────────────────────────────────────────
  const b = await makeCustomer(superadmin.cookie, starter.id, "b");
  await setMode(superadmin.cookie, b.subscription.id, "HARD");
  const ownerB = await signIn(b.ownerEmail, PASSWORD);

  // Website channel + conversation fixtures for send tests.
  const bChannel = await prisma.channel.create({
    data: {
      workspaceId: b.workspace.id,
      provider: "WEBSITE",
      externalAccountId: `wt_probe_${runId}`,
      displayName: "Probe B site",
      status: "CONNECTED",
      config: { connectionMethod: "widget" },
    },
  });
  const bContact = await prisma.contact.create({
    data: { workspaceId: b.workspace.id, displayName: "Probe B Visitor" },
  });
  const bConversation = await prisma.conversation.create({
    data: {
      workspaceId: b.workspace.id,
      channelId: bChannel.id,
      contactId: bContact.id,
      status: "OPEN",
      lastMessageAt: new Date(),
    },
  });

  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await prisma.subscription.update({
    where: { id: b.subscription.id },
    data: { currentPeriodEnd: yesterday },
  });
  const sweep1 = await request(
    "POST",
    "/api/admin/subscriptions/lifecycle/run",
    superadmin.cookie,
    {},
  );
  const t1 = (sweep1.json?.transitions ?? []).filter(
    (t: any) => t.subscriptionId === b.subscription.id,
  );
  let subB = await prisma.subscription.findUnique({ where: { id: b.subscription.id } });
  check(
    "lifecycle: period ended → PAST_DUE with grace stamp",
    sweep1.status === 200 &&
      t1.some((t: any) => t.to === "PAST_DUE") &&
      subB?.status === "PAST_DUE" &&
      Boolean(subB?.graceEndsAt),
    `status=${subB?.status} transitions=${JSON.stringify(t1)}`,
  );

  // Age the grace window into the past → READ_ONLY on next sweep.
  await prisma.subscription.update({
    where: { id: b.subscription.id },
    data: { graceEndsAt: yesterday },
  });
  const sweep2 = await request(
    "POST",
    "/api/admin/subscriptions/lifecycle/run",
    superadmin.cookie,
    {},
  );
  subB = await prisma.subscription.findUnique({ where: { id: b.subscription.id } });
  check(
    "lifecycle: grace expired → READ_ONLY",
    sweep2.status === 200 && subB?.status === "READ_ONLY",
    `status=${subB?.status}`,
  );

  const sendBlocked = await request(
    "POST",
    `/api/workspaces/${b.workspace.id}/conversations/${bConversation.id}/messages`,
    ownerB.cookie,
    { content: "Hello from read-only" },
  );
  check(
    "HARD READ_ONLY outbound send → 403 SUBSCRIPTION_RESTRICTED",
    sendBlocked.status === 403 &&
      sendBlocked.json?.error?.code === "SUBSCRIPTION_RESTRICTED",
    `got ${sendBlocked.status}: ${sendBlocked.text.slice(0, 200)}`,
  );

  const bStart = await request(
    "POST",
    `/api/widget/${bChannel.externalAccountId}/conversations`,
    undefined,
    { name: "Probe B Visitor 2" },
  );
  const bVisitorToken = bStart.json?.visitorToken ?? bStart.json?.token;
  const bInbound = await request(
    "POST",
    `/api/widget/${bChannel.externalAccountId}/messages`,
    undefined,
    { content: "Still here?" },
    { "x-visitor-token": bVisitorToken },
  );
  check(
    "HARD READ_ONLY inbound widget capture still works",
    bInbound.status === 201,
    `got ${bInbound.status}`,
  );

  await setMode(superadmin.cookie, b.subscription.id, "SOFT");
  const sendSoft = await request(
    "POST",
    `/api/workspaces/${b.workspace.id}/conversations/${bConversation.id}/messages`,
    ownerB.cookie,
    { content: "Hello from soft read-only" },
  );
  check(
    "SOFT READ_ONLY outbound send allowed (lifecycle is HARD-only)",
    sendSoft.status === 200 || sendSoft.status === 201,
    `got ${sendSoft.status}: ${sendSoft.text.slice(0, 160)}`,
  );

  await setMode(superadmin.cookie, b.subscription.id, "HARD");
  await prisma.subscription.update({
    where: { id: b.subscription.id },
    data: { statusChangedAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000) },
  });
  const sweep3 = await request(
    "POST",
    "/api/admin/subscriptions/lifecycle/run",
    superadmin.cookie,
    {},
  );
  subB = await prisma.subscription.findUnique({ where: { id: b.subscription.id } });
  check(
    "lifecycle: read-only aged 15d → SUSPENDED",
    sweep3.status === 200 && subB?.status === "SUSPENDED",
    `status=${subB?.status}`,
  );

  const lifecycleNonAdmin = await request(
    "POST",
    "/api/admin/subscriptions/lifecycle/run",
    ownerB.cookie,
    {},
  );
  check(
    "non-admin lifecycle run → 404",
    lifecycleNonAdmin.status === 404,
    `got ${lifecycleNonAdmin.status}`,
  );

  const audit = await prisma.platformAuditLog.findMany({
    where: {
      actorEmail: "system:lifecycle",
      targetId: b.subscription.id,
    },
    select: { action: true },
  });
  check(
    "lifecycle transitions audit-logged (system:lifecycle)",
    audit.length >= 3 && audit.every((row) => row.action === "subscription.lifecycle_transition"),
    `rows=${audit.length}`,
  );

  // ── Metering columns ───────────────────────────────────────────────
  const metered = await prisma.aiUsageLog.create({
    data: {
      workspaceId: a.workspace.id,
      userId: a.owner.id,
      action: "suggest",
      provider: "groq",
      model: "probe-model",
      inputTokens: 111,
      outputTokens: 22,
    },
  });
  const meteredBack = await prisma.aiUsageLog.findUnique({ where: { id: metered.id } });
  const legacy = await prisma.aiUsageLog.create({
    data: { workspaceId: a.workspace.id, userId: a.owner.id, action: "suggest" },
  });
  const legacyBack = await prisma.aiUsageLog.findUnique({ where: { id: legacy.id } });
  check(
    "metering columns round-trip; unmetered rows stay null, cost null",
    meteredBack?.provider === "groq" &&
      meteredBack?.inputTokens === 111 &&
      meteredBack?.outputTokens === 22 &&
      meteredBack?.estimatedCostUsd === null &&
      legacyBack?.provider === null &&
      legacyBack?.inputTokens === null,
  );

  // ── HARD-default migration predicate ───────────────────────────────
  // Re-running the migration SQL must flip current public-plan
  // SHADOW/SOFT rows to HARD and leave non-public + CANCELLED alone.
  // (Formerly the Internal plan; it is no longer seeded/protected,
  // so any non-public plan proves the predicate.)
  const internal =
    (await prisma.plan.findFirst({
      where: { isPublic: false },
      select: { id: true },
    })) ??
    (await prisma.plan.create({
      data: {
        code: `nonpublic-probe-${runId}`,
        version: 1,
        name: `Non-public Probe ${runId}`,
        status: "PUBLISHED",
        isPublic: false,
      },
      select: { id: true },
    }));
  const migOrg = await prisma.organization.create({
    data: { name: `Probe Migration ${runId}`, slug: `probe-migration-${runId}` },
  });
  cleanupOrganizationIds.push(migOrg.id);
  const migFixtures = internal
    ? await Promise.all([
        prisma.subscription.create({
          data: { organizationId: migOrg.id, planId: starter.id, status: "ACTIVE", enforcementMode: "SHADOW" },
        }),
        prisma.subscription.create({
          data: { organizationId: migOrg.id, planId: starter.id, status: "PAST_DUE", enforcementMode: "SOFT" },
        }),
        prisma.subscription.create({
          data: { organizationId: migOrg.id, planId: internal.id, status: "ACTIVE", enforcementMode: "SHADOW" },
        }),
        prisma.subscription.create({
          data: { organizationId: migOrg.id, planId: starter.id, status: "CANCELLED", enforcementMode: "SHADOW" },
        }),
      ])
    : [];
  const migrationSql = readFileSync(
    "prisma/migrations/20261213180000_enforcement_hard_default/migration.sql",
    "utf8",
  );
  for (const statement of migrationSql.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) {
    await prisma.$executeRawUnsafe(statement);
  }
  const migModes = await Promise.all(
    migFixtures.map((f) =>
      prisma.subscription.findUnique({ where: { id: f.id }, select: { enforcementMode: true } }),
    ),
  );
  check(
    "migration flips public SHADOW/SOFT → HARD, non-public + CANCELLED untouched",
    migModes[0]?.enforcementMode === "HARD" &&
      migModes[1]?.enforcementMode === "HARD" &&
      migModes[2]?.enforcementMode === "SHADOW" &&
      migModes[3]?.enforcementMode === "SHADOW",
    JSON.stringify(migModes.map((m) => m?.enforcementMode)),
  );

  console.log(`\n${passed} passed, ${failed} failed`);
}

async function cleanup(): Promise<void> {
  for (const organizationId of cleanupOrganizationIds) {
    await prisma.entitlementOverride.deleteMany({ where: { organizationId } });
    await prisma.subscription.deleteMany({ where: { organizationId } });
    await prisma.workspace.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
  }
  for (const email of cleanupUserEmails) {
    await prisma.user.deleteMany({ where: { email } });
  }
  await prisma.invitation.deleteMany({ where: { email: { contains: runId } } });
}

main()
  .catch((error) => {
    console.error(error);
    failed += 1;
  })
  .finally(async () => {
    await cleanup().catch((error) => console.error("cleanup failed", error));
    await prisma.$disconnect();
    process.exit(failed > 0 ? 1 : 0);
  });
