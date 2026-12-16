import { AppError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import type { Channel, ChannelStatus, Provider } from "@/generated/prisma/client";

/**
 * Channel identity uniqueness (2026-12-16).
 *
 * A Facebook Page / Instagram account / WhatsApp number / Telegram
 * bot / Gmail mailbox is a single external identity: the platform
 * delivers its inbound events to ONE webhook destination, and our
 * webhook processor resolves the receiving channel by
 * provider + externalAccountId. If the same identity is connected in
 * two workspaces, inbound silently lands in whichever row the lookup
 * happens to return and the other workspace sees nothing (Jeet hit
 * exactly this: Page connected in an old workspace, reconnected in a
 * new one, no messages arrived).
 *
 * So connecting an identity that is already active in a DIFFERENT
 * workspace is blocked with a clear error; disconnecting it there
 * first is the move path. Same-workspace reconnect is untouched.
 * WEBSITE (random per-channel token) and MOCK (workspace-scoped dev
 * id) identities are unique by construction and excluded.
 *
 * No DB unique index: a partial unique index on
 * (provider, externalAccountId) WHERE status <> 'DISCONNECTED' would
 * fail the boot migration on any database that already holds legacy
 * duplicates — the exact state this guard exists to clean up — and
 * Prisma cannot express partial uniques in the schema. App-level
 * guard + deterministic webhook resolution instead; revisit the
 * index once duplicates are known to be gone.
 */

const GLOBALLY_UNIQUE_PROVIDERS: ReadonlySet<string> = new Set([
  "FACEBOOK",
  "INSTAGRAM",
  "WHATSAPP",
  "TELEGRAM",
  "TIKTOK",
  "GMAIL",
]);

const PROVIDER_LABELS: Record<string, string> = {
  FACEBOOK: "Facebook Page",
  INSTAGRAM: "Instagram account",
  WHATSAPP: "WhatsApp number",
  TELEGRAM: "Telegram bot",
  TIKTOK: "TikTok account",
  GMAIL: "Gmail mailbox",
};

export function isGloballyUniqueProvider(provider: string): boolean {
  return GLOBALLY_UNIQUE_PROVIDERS.has(provider);
}

/**
 * Block connecting `externalAccountId` into `workspaceId` when the
 * same identity is already active (any status except DISCONNECTED —
 * ERROR/EXPIRED rows still own the identity and still receive
 * webhook resolution) in another workspace.
 *
 * The other workspace is named only when the actor can already see
 * it (member of it, or same organization as the target workspace);
 * otherwise the message stays generic so one customer cannot probe
 * another customer's workspace names.
 */
export async function assertChannelNotConnectedElsewhere(input: {
  actorUserId?: string;
  workspaceId: string;
  provider: string;
  externalAccountId: string;
}): Promise<void> {
  const { actorUserId, workspaceId, provider, externalAccountId } = input;
  if (!externalAccountId || !isGloballyUniqueProvider(provider)) return;

  const duplicates = await prisma.channel.findMany({
    where: {
      provider: provider as Provider,
      // Gmail externalAccountId is the mailbox address, stored
      // lowercased at connect; match legacy rows case-insensitively.
      externalAccountId:
        provider === "GMAIL"
          ? { equals: externalAccountId, mode: "insensitive" }
          : externalAccountId,
      workspaceId: { not: workspaceId },
      status: { not: "DISCONNECTED" },
    },
    orderBy: { createdAt: "asc" },
    take: 5,
    select: {
      id: true,
      status: true,
      workspace: {
        select: {
          id: true,
          name: true,
          organizationId: true,
          members: actorUserId
            ? { where: { userId: actorUserId }, select: { id: true }, take: 1 }
            : false,
        },
      },
    },
  });
  if (duplicates.length === 0) return;

  const other = duplicates[0]!;
  const target = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { organizationId: true },
  });
  const actorIsMember =
    "members" in other.workspace && Array.isArray(other.workspace.members)
      ? other.workspace.members.length > 0
      : false;
  const canNameWorkspace =
    actorIsMember ||
    (target !== null && target.organizationId === other.workspace.organizationId);

  const label = PROVIDER_LABELS[provider] ?? "account";
  const where = canNameWorkspace
    ? `workspace "${other.workspace.name}"`
    : "another workspace";
  throw new AppError(
    `This ${label} is already connected to ${where}. ` +
      `Incoming messages go to that workspace, so connecting it here as well would leave this workspace without new messages. ` +
      `Disconnect it in ${canNameWorkspace ? `"${other.workspace.name}"` : "that workspace"} first, then connect it here.`,
    "CHANNEL_ALREADY_CONNECTED",
    409,
  );
}

const STATUS_RANK: Record<ChannelStatus, number> = {
  CONNECTED: 0,
  ERROR: 1,
  EXPIRED: 2,
  DISCONNECTED: 3,
};

/**
 * Resolve the channel a webhook event belongs to.
 *
 * Deterministic even with legacy duplicates: prefer a CONNECTED row,
 * then ERROR/EXPIRED, then DISCONNECTED; within a status prefer the
 * earliest externalAccountId in the caller's list (WhatsApp passes
 * phone_number_id before the WABA entry id), then the oldest row.
 * Multiple active duplicates log a warning so the mess is visible in
 * worker logs instead of silently misrouting.
 */
export async function resolveChannelForWebhook(
  provider: Provider,
  externalAccountIds: string[],
): Promise<Channel | null> {
  const ids = [...new Set(externalAccountIds.filter(Boolean))];
  if (ids.length === 0) return null;

  const candidates = await prisma.channel.findMany({
    where: { provider, externalAccountId: { in: ids } },
    orderBy: { createdAt: "asc" },
  });
  if (candidates.length === 0) return null;

  const active = candidates.filter((channel) => channel.status !== "DISCONNECTED");
  if (active.length > 1) {
    console.warn(
      `[webhook] duplicate ${provider} channels for externalAccountId ` +
        `${active[0]!.externalAccountId}: ${active
          .map((channel) => `${channel.id} (workspace ${channel.workspaceId}, ${channel.status})`)
          .join(", ")} — routing to the CONNECTED/oldest row; disconnect the others`,
    );
  }

  const idRank = new Map(ids.map((id, index) => [id, index]));
  candidates.sort((a, b) => {
    const byStatus = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (byStatus !== 0) return byStatus;
    const byId = (idRank.get(a.externalAccountId) ?? 0) - (idRank.get(b.externalAccountId) ?? 0);
    if (byId !== 0) return byId;
    return a.createdAt.getTime() - b.createdAt.getTime();
  });
  return candidates[0] ?? null;
}
