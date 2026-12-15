import { NextResponse } from "next/server";

import { apiError } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { prisma } from "@/lib/prisma";
import { platformAnalyticsService } from "@/services/platform-analytics.service";

/**
 * Platform admin only (404 for everyone else). Everything the
 * superadmin Overview (/admin) renders: platform-wide counts, the
 * latest 10 audit entries, and platform analytics. Dates serialize
 * to ISO strings; the client formats them.
 */
export async function GET(request: Request) {
  try {
    await requirePlatformAdminApi(request);
    const [
      userCount,
      platformAdminCount,
      workspaceCount,
      channelCount,
      connectedChannelCount,
      conversationCount,
      openConversationCount,
      messageCount,
      recentAudit,
      analytics,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { isPlatformAdmin: true } }),
      // Current-state counts exclude soft-deleted organizations.
      prisma.workspace.count({ where: { organization: { deletedAt: null } } }),
      prisma.channel.count({
        where: { workspace: { organization: { deletedAt: null } } },
      }),
      prisma.channel.count({
        where: { status: "CONNECTED", workspace: { organization: { deletedAt: null } } },
      }),
      prisma.conversation.count({
        where: { workspace: { organization: { deletedAt: null } } },
      }),
      prisma.conversation.count({
        where: { status: "OPEN", workspace: { organization: { deletedAt: null } } },
      }),
      prisma.message.count({
        where: { conversation: { workspace: { organization: { deletedAt: null } } } },
      }),
      prisma.platformAuditLog.findMany({
        orderBy: { createdAt: "desc" },
        take: 10,
      }),
      platformAnalyticsService.getPlatformAnalytics(),
    ]);
    return NextResponse.json({
      userCount,
      platformAdminCount,
      workspaceCount,
      channelCount,
      connectedChannelCount,
      conversationCount,
      openConversationCount,
      messageCount,
      recentAudit,
      analytics,
    });
  } catch (error) {
    return apiError(error);
  }
}
