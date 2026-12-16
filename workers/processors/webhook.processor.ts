import type { Job } from "bullmq";

import { prisma } from "@/lib/prisma";
import { resolveChannelForWebhook } from "@/lib/channel-identity";
import { workspaceUnavailableReason } from "@/lib/workspace-availability";
import { getProvider } from "@/integrations/registry";
import { messagingService } from "@/services/messaging.service";
import type { WebhookJobData } from "@/types/queue";
import { providerEnumToId } from "@/types/messaging";

/**
 * Webhook processor (Phase 4, Phase 0 §6): load the persisted raw
 * WebhookEvent → provider.parseWebhook() → ingest each normalized
 * message through the messaging engine (which resolves channel /
 * contact identity / conversation and dedupes on externalMessageId)
 * → mark the event PROCESSED. Already-PROCESSED events are skipped,
 * so BullMQ retries and duplicate enqueues are safe.
 */
export async function processWebhookJob(job: Job<WebhookJobData>): Promise<void> {
  const event = await prisma.webhookEvent.findUnique({ where: { id: job.data.webhookEventId } });
  if (!event) {
    console.warn(`[worker:webhook] event ${job.data.webhookEventId} not found — skipping`);
    return;
  }
  if (event.status === "PROCESSED") {
    console.log(`[worker:webhook] event ${event.id} already PROCESSED — skipping`);
    return;
  }

  try {
    const provider = getProvider(providerEnumToId(event.provider));
    const messages = provider.parseWebhook(event.payload);
    // Delivery/read receipts are not messages — providers that emit
    // them expose parseStatusUpdates (Phase 5, Meta). An event may
    // carry ONLY status updates and still be fully processed.
    const statusUpdates = provider.parseStatusUpdates?.(event.payload) ?? [];

    const payload = (event.payload ?? {}) as Record<string, unknown>;
    let channel = event.channelId
      ? await prisma.channel.findUnique({ where: { id: event.channelId } })
      : null;
    if (!channel && typeof payload.channelId === "string") {
      channel = await prisma.channel.findUnique({ where: { id: payload.channelId } });
    }
    if (!channel && typeof payload.channelExternalAccountId === "string") {
      channel = await resolveChannelForWebhook(event.provider, [
        payload.channelExternalAccountId,
      ]);
    }
    if (!channel) {
      // Meta payloads address the receiving account via entry[].id
      // (Facebook Page id / Instagram account id). Candidate ids are
      // ordered: the resolver prefers earlier ids within a status.
      const entryIds = new Set<string>();
      const orderedIds: string[] = [];
      if (Array.isArray(payload.entry)) {
        for (const entry of payload.entry) {
          if (
            entry &&
            typeof entry === "object" &&
            typeof (entry as { id?: unknown }).id === "string"
          ) {
            entryIds.add((entry as { id: string }).id);
          }
        }
      }
      // WhatsApp payloads address the channel by phone_number_id in
      // each change's value.metadata — entry[].id is the WABA id and
      // does NOT identify the channel (Phase 6).
      if (payload.object === "whatsapp_business_account" && Array.isArray(payload.entry)) {
        for (const entry of payload.entry) {
          if (!entry || typeof entry !== "object") continue;
          const changes = (entry as { changes?: unknown }).changes;
          if (!Array.isArray(changes)) continue;
          for (const change of changes) {
            if (!change || typeof change !== "object") continue;
            const metadata = (change as { value?: { metadata?: { phone_number_id?: unknown } } })
              .value?.metadata;
            if (typeof metadata?.phone_number_id === "string") {
              // Phone number id identifies the channel; it must win
              // over the WABA entry id in resolution order.
              if (!entryIds.has(metadata.phone_number_id)) {
                orderedIds.unshift(metadata.phone_number_id);
              }
              entryIds.add(metadata.phone_number_id);
            }
          }
        }
      }
      for (const update of statusUpdates) {
        if (update.channelExternalAccountId) entryIds.add(update.channelExternalAccountId);
      }
      if (entryIds.size > 0) {
        for (const id of entryIds) {
          if (!orderedIds.includes(id)) orderedIds.push(id);
        }
        // Deterministic resolution (lib/channel-identity): CONNECTED
        // row wins over legacy duplicates, duplicates log a warning.
        channel = await resolveChannelForWebhook(event.provider, orderedIds);
      }
    }
    if (!channel) {
      await prisma.webhookEvent.update({
        where: { id: event.id },
        data: {
          status: "IGNORED",
          processedAt: new Date(),
          error: "No matching channel for webhook payload",
        },
      });
      console.warn(`[worker:webhook] event ${event.id} IGNORED — no matching channel`);
      return;
    }

    // Unavailable workspace (deleted organization / suspended
    // workspace): the raw event stays recorded, but nothing is
    // ingested (no contact/conversation/message, no automation) and
    // delivery receipts are not applied. Restoring/resuming does
    // not replay ignored events.
    const workspace = await prisma.workspace.findUnique({
      where: { id: channel.workspaceId },
      select: { suspendedAt: true, organization: { select: { deletedAt: true } } },
    });
    const unavailable = workspace ? workspaceUnavailableReason(workspace) : null;
    if (!workspace || unavailable) {
      const label =
        unavailable === "workspace_suspended" ? "Workspace suspended" : "Organization deleted";
      await prisma.webhookEvent.update({
        where: { id: event.id },
        data: {
          status: "IGNORED",
          processedAt: new Date(),
          error: `${label} — inbound not processed`,
        },
      });
      console.warn(`[worker:webhook] event ${event.id} IGNORED — ${label.toLowerCase()}`);
      return;
    }

    for (const message of messages) {
      const result = await messagingService.ingestInboundMessage(
        channel.workspaceId,
        channel.id,
        message,
      );
      if (result.deduplicated) {
        console.log(
          `[worker:webhook] duplicate inbound ${message.externalMessageId} ignored (idempotent)`,
        );
      }
    }

    if (statusUpdates.length > 0) {
      const advanced = await messagingService.applyDeliveryStatusUpdates(channel.id, statusUpdates);
      if (advanced > 0) {
        console.log(`[worker:webhook] event ${event.id}: ${advanced} message status update(s)`);
      }
    }

    await prisma.webhookEvent.update({
      where: { id: event.id },
      data: { status: "PROCESSED", processedAt: new Date(), error: null },
    });
  } catch (error) {
    await prisma.webhookEvent
      .update({
        where: { id: event.id },
        data: {
          status: "FAILED",
          error: error instanceof Error ? error.message : "Unknown webhook processing error",
        },
      })
      .catch(() => undefined);
    throw error;
  }
}
