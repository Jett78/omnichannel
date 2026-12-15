/**
 * Entitlement engine (Phase C — SHADOW mode).
 *
 * Plans carry entitlement VALUES in the database (PlanEntitlement
 * rows) so the superadmin can create/version plans without a deploy,
 * but the set of KEYS is fixed here in code: the admin UI can only
 * set values for keys this registry knows, and Phase D enforcement
 * will check exactly these keys.
 *
 * Value semantics:
 *  - quantity keys: number = limit, null = unlimited.
 *  - feature keys: boolean.
 *
 * Effective entitlements for an organization =
 *   current subscription's plan values
 *   → active EntitlementOverrides replace the value outright
 *     (the only per-customer adjustment; add-ons were removed
 *     2026-12-15 as confusing)
 *     (org-level first, then workspace-level when a workspaceId is
 *     given — the more specific override wins).
 *
 * Phase C computes and displays only. NOTHING here blocks an action;
 * enforcement (requireFeature/assertQuota) arrives in Phase D.
 */

export type EntitlementKind = "quantity" | "feature";
export type EntitlementValue = number | boolean | null;

export interface EntitlementDefinition {
  kind: EntitlementKind;
  label: string;
  description: string;
  /** Used when no plan/subscription provides a value. */
  default: EntitlementValue;
  /** Display unit for quantities (e.g. bytes formatting handled in UI). */
  unit?: "bytes" | "days";
}

export const ENTITLEMENT_REGISTRY = {
  "members.max": {
    kind: "quantity",
    label: "Team members (seats)",
    description: "Distinct users across all of the organization's workspaces.",
    default: 0,
  },
  "channels.max": {
    kind: "quantity",
    label: "Connected channels",
    description: "Each connected messaging account counts as one channel.",
    default: 0,
  },
  "workspaces.max": {
    kind: "quantity",
    label: "Workspaces",
    description: "Workspaces under the organization.",
    default: 0,
  },
  "teams.max": {
    kind: "quantity",
    label: "Teams",
    description: "Teams across all workspaces.",
    default: 0,
  },
  "conversations.monthly.max": {
    kind: "quantity",
    label: "Conversations / month",
    description:
      "Distinct conversations with message activity per calendar month (Asia/Kathmandu). Inbound is never blocked; replies in already-counted conversations always work.",
    default: null,
  },
  "ai.actions.monthly": {
    kind: "quantity",
    label: "AI actions / month",
    description: "AI assistant and auto-reply actions per calendar month.",
    default: 0,
  },
  "ai.tokens.monthly": {
    kind: "quantity",
    label: "AI tokens / month",
    description: "Reserved for token metering (Phase D); unlimited until then.",
    default: null,
  },
  "knowledge.entries.max": {
    kind: "quantity",
    label: "Knowledge entries",
    description: "Knowledge-base entries across all workspaces.",
    default: 0,
  },
  "knowledge.documents.max": {
    kind: "quantity",
    label: "Knowledge documents",
    description: "Uploaded knowledge documents across all workspaces.",
    default: 0,
  },
  "knowledge.storage.bytes": {
    kind: "quantity",
    label: "Knowledge storage",
    description: "Total size of uploaded knowledge documents.",
    default: 0,
    unit: "bytes",
  },
  "automation.rules.max": {
    kind: "quantity",
    label: "Enabled automation rules",
    description: "Enabled automation rules across all workspaces.",
    default: 0,
  },
  "webhooks.max": {
    kind: "quantity",
    label: "Outgoing webhooks",
    description: "Outgoing webhook endpoints across all workspaces.",
    default: 0,
  },
  "history.retentionDays": {
    kind: "quantity",
    label: "Searchable history (days)",
    description: "How far back conversations stay searchable. Data is not deleted.",
    default: null,
    unit: "days",
  },
  "ai.assistant.enabled": {
    kind: "feature",
    label: "AI assistant",
    description: "Composer AI: suggest, rewrite, summarize, sentiment, translate.",
    default: false,
  },
  "ai.autoReply.enabled": {
    kind: "feature",
    label: "AI auto-reply",
    description: "Automation action that replies with AI grounded in the knowledge base.",
    default: false,
  },
  "ai.byok.enabled": {
    kind: "feature",
    label: "Bring your own AI key",
    description: "Per-workspace AI provider configuration with the customer's own key.",
    default: false,
  },
  "ai.storeGrounding.enabled": {
    kind: "feature",
    label: "Store-grounded AI replies",
    description: "AI replies grounded in live store products, with product photos.",
    default: false,
  },
  "automation.enabled": {
    kind: "feature",
    label: "Automation rules",
    description: "Trigger/condition/action automation engine.",
    default: false,
  },
  "webhooks.enabled": {
    kind: "feature",
    label: "Outgoing webhooks",
    description: "Signed event webhooks to customer systems.",
    default: false,
  },
  "storeConnection.enabled": {
    kind: "feature",
    label: "Store connection",
    description: "Connect an ecommerce store API for product lookup.",
    default: false,
  },
  "whatsapp.templates.enabled": {
    kind: "feature",
    label: "WhatsApp templates",
    description: "WhatsApp message template management.",
    default: false,
  },
  "analytics.advanced": {
    kind: "feature",
    label: "Advanced analytics",
    description: "Full analytics beyond the basic overview.",
    default: false,
  },
  "data.export.enabled": {
    kind: "feature",
    label: "Data export",
    description: "Export conversations and contacts.",
    default: false,
  },
  "support.priority.enabled": {
    kind: "feature",
    label: "Priority support",
    description: "Priority support from Nepal Tech.",
    default: false,
  },
  "support.24x7.enabled": {
    kind: "feature",
    label: "24/7 support",
    description: "Round-the-clock support from Nepal Tech.",
    default: false,
  },
  "onboarding.program.enabled": {
    kind: "feature",
    label: "Onboarding program",
    description: "Guided onboarding program with Nepal Tech.",
    default: false,
  },
} as const satisfies Record<string, EntitlementDefinition>;

export type EntitlementKey = keyof typeof ENTITLEMENT_REGISTRY;

export const ENTITLEMENT_KEYS = Object.keys(ENTITLEMENT_REGISTRY) as EntitlementKey[];
export const QUANTITY_KEYS = ENTITLEMENT_KEYS.filter(
  (key) => ENTITLEMENT_REGISTRY[key].kind === "quantity",
);
export const FEATURE_KEYS = ENTITLEMENT_KEYS.filter(
  (key) => ENTITLEMENT_REGISTRY[key].kind === "feature",
);

export function isEntitlementKey(key: string): key is EntitlementKey {
  return key in ENTITLEMENT_REGISTRY;
}

/** Coerce a stored Json value into the registry's expected shape. */
export function normalizeEntitlementValue(
  key: EntitlementKey,
  raw: unknown,
): EntitlementValue {
  const definition = ENTITLEMENT_REGISTRY[key];
  if (definition.kind === "feature") {
    return typeof raw === "boolean" ? raw : (definition.default as boolean);
  }
  if (raw === null) return null; // unlimited
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return raw;
  return definition.default;
}

/** Registry entry widened to the definition type (unit is optional). */
export function entitlementDefinition(key: EntitlementKey): EntitlementDefinition {
  return ENTITLEMENT_REGISTRY[key];
}
