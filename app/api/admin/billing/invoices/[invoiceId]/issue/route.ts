import { NextResponse } from "next/server";
import { z } from "zod";

import { apiError, parseJsonBody } from "@/lib/api";
import { requirePlatformAdminApi } from "@/lib/platform-admin";
import { billingService } from "@/services/billing.service";

interface RouteContext {
  params: Promise<{ invoiceId: string }>;
}

const bodySchema = z.object({
  dueInDays: z.number().int().min(0).max(365).default(7),
});

/** DRAFT → OPEN; emails the organization's owners. */
export async function POST(request: Request, context: RouteContext) {
  try {
    const admin = await requirePlatformAdminApi(request);
    const { invoiceId } = await context.params;
    const raw = await parseJsonBody(request).catch(() => ({}));
    const { dueInDays } = bodySchema.parse(raw ?? {});
    const invoice = await billingService.issueInvoice(admin, invoiceId, dueInDays);
    return NextResponse.json({ invoice });
  } catch (error) {
    return apiError(error);
  }
}
