import { connection } from "next/server";

import { SubscriptionDetail } from "@/features/admin/subscription-detail";
import { requirePlatformAdminPage } from "@/lib/platform-admin";

/**
 * Subscription detail for one organization. Guard renders on the
 * server; the detail loads client-side via React Query
 * (GET /api/admin/subscriptions/detail/[organizationId]) so revisits
 * render from cache. A missing organization shows a not-found state
 * in the client component (the API returns 404).
 */
export default async function AdminSubscriptionDetailPage({
  params,
}: {
  params: Promise<{ organizationId: string }>;
}) {
  await connection();
  // Guard before any query — layout guard alone leaks via streaming.
  await requirePlatformAdminPage();
  const { organizationId } = await params;

  return <SubscriptionDetail organizationId={organizationId} />;
}
