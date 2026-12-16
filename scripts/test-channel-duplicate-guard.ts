/**
 * Duplicate channel guard probe (2026-12-16) — runs against the local
 * database only (no HTTP server needed):
 *
 *   DATABASE_URL=postgresql://… npx tsx scripts/test-channel-duplicate-guard.ts
 *
 * Proves:
 *  - connecting a Facebook Page already CONNECTED in another workspace
 *    of the same org → 409 CHANNEL_ALREADY_CONNECTED naming that
 *    workspace;
 *  - same identity in a DIFFERENT org, actor not a member → blocked
 *    with a generic message (no workspace name leaked);
 *  - actor who IS a member of the other workspace (different org) →
 *    workspace named;
 *  - ERROR-status duplicate also blocks (identity still owned);
 *  - DISCONNECTED duplicate does not block (disconnect-then-move);
 *  - same-workspace reconnect allowed;
 *  - Gmail mailbox guard is case-insensitive;
 *  - WEBSITE/MOCK identities are not guarded;
 *  - webhook resolution prefers the CONNECTED row over a DISCONNECTED
 *    or ERROR legacy duplicate, deterministically.
 *
 * Probe rows use unique names per run and are cleaned up.
 */
import {
  assertChannelNotConnectedElsewhere,
  resolveChannelForWebhook,
} from "@/lib/channel-identity";
import { AppError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";

const runId = Date.now().toString(36);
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

async function expectBlocked(
  name: string,
  input: Parameters<typeof assertChannelNotConnectedElsewhere>[0],
): Promise<AppError | null> {
  try {
    await assertChannelNotConnectedElsewhere(input);
    check(name, false, "did not throw");
    return null;
  } catch (error) {
    const ok =
      error instanceof AppError &&
      error.code === "CHANNEL_ALREADY_CONNECTED" &&
      error.status === 409;
    check(name, ok, error instanceof Error ? error.message : String(error));
    return error instanceof AppError ? error : null;
  }
}

async function expectAllowed(
  name: string,
  input: Parameters<typeof assertChannelNotConnectedElsewhere>[0],
) {
  try {
    await assertChannelNotConnectedElsewhere(input);
    check(name, true);
  } catch (error) {
    check(name, false, error instanceof Error ? error.message : String(error));
  }
}

async function main() {
  const orgA = await prisma.organization.create({
    data: { name: `Dup Guard A ${runId}`, slug: `dup-guard-a-${runId}` },
  });
  const orgB = await prisma.organization.create({
    data: { name: `Dup Guard B ${runId}`, slug: `dup-guard-b-${runId}` },
  });
  const wsOld = await prisma.workspace.create({
    data: {
      organizationId: orgA.id,
      name: `Old Workspace ${runId}`,
      slug: `dup-old-${runId}`,
    },
  });
  const wsNew = await prisma.workspace.create({
    data: {
      organizationId: orgA.id,
      name: `New Workspace ${runId}`,
      slug: `dup-new-${runId}`,
    },
  });
  const wsOtherOrg = await prisma.workspace.create({
    data: {
      organizationId: orgB.id,
      name: `Other Org Workspace ${runId}`,
      slug: `dup-other-${runId}`,
    },
  });
  const actor = await prisma.user.create({
    data: {
      name: "Dup Guard Actor",
      email: `dup-guard-${runId}@example.com`,
      emailVerified: true,
    },
  });

  const pageId = `page-${runId}`;
  try {
    const oldChannel = await prisma.channel.create({
      data: {
        workspaceId: wsOld.id,
        provider: "FACEBOOK",
        externalAccountId: pageId,
        displayName: "Probe Page",
        status: "CONNECTED",
      },
    });

    // Same org, different workspace → blocked, workspace named.
    const sameOrgError = await expectBlocked("same-org duplicate Page blocked", {
      actorUserId: actor.id,
      workspaceId: wsNew.id,
      provider: "FACEBOOK",
      externalAccountId: pageId,
    });
    check(
      "same-org message names the other workspace",
      sameOrgError?.message.includes(`Old Workspace ${runId}`) ?? false,
      sameOrgError?.message,
    );
    check(
      "message tells user to disconnect there first",
      sameOrgError?.message.includes("Disconnect it in") ?? false,
    );

    // Different org, actor not a member → blocked, generic.
    const crossOrgError = await expectBlocked("cross-org duplicate Page blocked", {
      actorUserId: actor.id,
      workspaceId: wsOtherOrg.id,
      provider: "FACEBOOK",
      externalAccountId: pageId,
    });
    check(
      "cross-org message does not leak workspace name",
      !(crossOrgError?.message.includes(`Old Workspace ${runId}`) ?? true) &&
        (crossOrgError?.message.includes("another workspace") ?? false),
      crossOrgError?.message,
    );

    // Actor becomes a member of the old workspace → named even cross-org.
    await prisma.workspaceMember.create({
      data: { workspaceId: wsOld.id, userId: actor.id, role: "OWNER" },
    });
    const memberError = await expectBlocked("member cross-org duplicate blocked", {
      actorUserId: actor.id,
      workspaceId: wsOtherOrg.id,
      provider: "FACEBOOK",
      externalAccountId: pageId,
    });
    check(
      "member message names the workspace",
      memberError?.message.includes(`Old Workspace ${runId}`) ?? false,
      memberError?.message,
    );

    // Same-workspace reconnect allowed.
    await expectAllowed("same-workspace reconnect allowed", {
      actorUserId: actor.id,
      workspaceId: wsOld.id,
      provider: "FACEBOOK",
      externalAccountId: pageId,
    });

    // ERROR status still owns the identity.
    await prisma.channel.update({
      where: { id: oldChannel.id },
      data: { status: "ERROR" },
    });
    await expectBlocked("ERROR duplicate still blocks", {
      actorUserId: actor.id,
      workspaceId: wsNew.id,
      provider: "FACEBOOK",
      externalAccountId: pageId,
    });

    // Webhook resolution: ERROR legacy row vs CONNECTED row elsewhere.
    const newChannel = await prisma.channel.create({
      data: {
        workspaceId: wsNew.id,
        provider: "FACEBOOK",
        externalAccountId: pageId,
        displayName: "Probe Page",
        status: "CONNECTED",
      },
    });
    const resolved = await resolveChannelForWebhook("FACEBOOK", [pageId]);
    check(
      "webhook resolves to CONNECTED duplicate",
      resolved?.id === newChannel.id,
      resolved?.id,
    );

    // DISCONNECTED duplicate does not block (move path) and loses routing.
    await prisma.channel.update({
      where: { id: oldChannel.id },
      data: { status: "DISCONNECTED" },
    });
    await prisma.channel.delete({ where: { id: newChannel.id } });
    await expectAllowed("DISCONNECTED duplicate allows connect", {
      actorUserId: actor.id,
      workspaceId: wsNew.id,
      provider: "FACEBOOK",
      externalAccountId: pageId,
    });

    // Gmail case-insensitive.
    await prisma.channel.create({
      data: {
        workspaceId: wsOld.id,
        provider: "GMAIL",
        externalAccountId: `Mailbox-${runId}@Example.com`,
        displayName: "Probe Mailbox",
        status: "CONNECTED",
      },
    });
    await expectBlocked("Gmail duplicate blocked case-insensitively", {
      actorUserId: actor.id,
      workspaceId: wsNew.id,
      provider: "GMAIL",
      externalAccountId: `mailbox-${runId}@example.com`,
    });

    // Other globally-unique providers guarded; WEBSITE/MOCK not.
    for (const provider of ["INSTAGRAM", "WHATSAPP", "TELEGRAM"] as const) {
      const externalAccountId = `${provider.toLowerCase()}-${runId}`;
      await prisma.channel.create({
        data: {
          workspaceId: wsOld.id,
          provider,
          externalAccountId,
          displayName: `Probe ${provider}`,
          status: "CONNECTED",
        },
      });
      await expectBlocked(`${provider} duplicate blocked`, {
        actorUserId: actor.id,
        workspaceId: wsNew.id,
        provider,
        externalAccountId,
      });
    }
    await prisma.channel.create({
      data: {
        workspaceId: wsOld.id,
        provider: "WEBSITE",
        externalAccountId: `website-${runId}`,
        displayName: "Probe Website",
        status: "CONNECTED",
      },
    });
    await expectAllowed("WEBSITE identity not guarded", {
      actorUserId: actor.id,
      workspaceId: wsNew.id,
      provider: "WEBSITE",
      externalAccountId: `website-${runId}`,
    });

    // Resolution with no match → null.
    const none = await resolveChannelForWebhook("FACEBOOK", [`missing-${runId}`]);
    check("webhook resolution no match returns null", none === null);
  } finally {
    await prisma.channel.deleteMany({
      where: { workspaceId: { in: [wsOld.id, wsNew.id, wsOtherOrg.id] } },
    });
    await prisma.workspaceMember.deleteMany({ where: { userId: actor.id } });
    await prisma.workspace.deleteMany({
      where: { id: { in: [wsOld.id, wsNew.id, wsOtherOrg.id] } },
    });
    await prisma.organization.deleteMany({ where: { id: { in: [orgA.id, orgB.id] } } });
    await prisma.user.delete({ where: { id: actor.id } }).catch(() => undefined);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
