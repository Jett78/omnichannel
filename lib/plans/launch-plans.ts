import type { EntitlementKey, EntitlementValue } from "@/lib/entitlements-registry";

/**
 * Launch plans (Phase C) — single source of truth shared by the
 * migration SQL (20261211153000_plans_subscriptions, which inserts
 * these rows into existing databases) and prisma/seed.ts (which
 * upserts them on fresh installs). Deterministic ids keep the two
 * paths identical. Prices are whole NPR rupees; quantity null =
 * unlimited.
 *
 * Bands mirror the local market benchmark researched 2026-12-07;
 * features gate only things the product actually has.
 */

export interface LaunchPlanPrice {
  interval: "MONTH" | "YEAR";
  amount: number;
  compareAtAmount: number | null;
}

export interface LaunchPlan {
  id: string;
  code: string;
  version: number;
  name: string;
  description: string;
  trialDays: number;
  isPublic: boolean;
  sortOrder: number;
  prices: LaunchPlanPrice[];
  entitlements: Record<EntitlementKey, EntitlementValue>;
}

const ALL_FEATURES_ON: Record<string, boolean> = {
  "ai.assistant.enabled": true,
  "ai.autoReply.enabled": true,
  "ai.byok.enabled": true,
  "ai.storeGrounding.enabled": true,
  "automation.enabled": true,
  "webhooks.enabled": true,
  "storeConnection.enabled": true,
  "whatsapp.templates.enabled": true,
  "analytics.advanced": true,
  "data.export.enabled": true,
};

export const LAUNCH_PLANS: LaunchPlan[] = [
  {
    id: "plan_starter_v1",
    code: "starter",
    version: 1,
    name: "Starter",
    description: "Shared inbox for a small team getting started.",
    trialDays: 7,
    isPublic: true,
    sortOrder: 1,
    prices: [
      { interval: "YEAR", amount: 24000, compareAtAmount: 30000 },
      { interval: "MONTH", amount: 2500, compareAtAmount: null },
    ],
    entitlements: {
      "members.max": 2,
      "channels.max": 3,
      "workspaces.max": 1,
      "teams.max": 1,
      "ai.actions.monthly": 200,
      "ai.tokens.monthly": null,
      "knowledge.entries.max": 10,
      "knowledge.documents.max": 5,
      "knowledge.storage.bytes": 52428800,
      "automation.rules.max": 5,
      "webhooks.max": 0,
      "history.retentionDays": 90,
      "ai.assistant.enabled": true,
      "ai.autoReply.enabled": true,
      "ai.byok.enabled": false,
      "ai.storeGrounding.enabled": false,
      "automation.enabled": true,
      "webhooks.enabled": false,
      "storeConnection.enabled": false,
      "whatsapp.templates.enabled": true,
      "analytics.advanced": false,
      "data.export.enabled": false,
    },
  },
  {
    id: "plan_pro_v1",
    code: "pro",
    version: 1,
    name: "Pro",
    description: "For growing teams that need integrations and full history.",
    trialDays: 7,
    isPublic: true,
    sortOrder: 2,
    prices: [
      { interval: "YEAR", amount: 32000, compareAtAmount: 40000 },
      { interval: "MONTH", amount: 3333, compareAtAmount: null },
    ],
    entitlements: {
      "members.max": 8,
      "channels.max": 8,
      "workspaces.max": 1,
      "teams.max": 5,
      "ai.actions.monthly": 2000,
      "ai.tokens.monthly": null,
      "knowledge.entries.max": 50,
      "knowledge.documents.max": 50,
      "knowledge.storage.bytes": 524288000,
      "automation.rules.max": 50,
      "webhooks.max": 5,
      "history.retentionDays": null,
      "ai.assistant.enabled": true,
      "ai.autoReply.enabled": true,
      "ai.byok.enabled": true,
      "ai.storeGrounding.enabled": false,
      "automation.enabled": true,
      "webhooks.enabled": true,
      "storeConnection.enabled": true,
      "whatsapp.templates.enabled": true,
      "analytics.advanced": true,
      "data.export.enabled": false,
    },
  },
  {
    id: "plan_growth_v1",
    code: "growth",
    version: 1,
    name: "Growth",
    description: "Store-grounded AI replies and room to scale.",
    trialDays: 7,
    isPublic: true,
    sortOrder: 3,
    prices: [
      { interval: "YEAR", amount: 57600, compareAtAmount: 72000 },
      { interval: "MONTH", amount: 6000, compareAtAmount: null },
    ],
    entitlements: {
      "members.max": 12,
      "channels.max": 12,
      "workspaces.max": 2,
      "teams.max": 10,
      "ai.actions.monthly": 10000,
      "ai.tokens.monthly": null,
      "knowledge.entries.max": 200,
      "knowledge.documents.max": 200,
      "knowledge.storage.bytes": 2147483648,
      "automation.rules.max": null,
      "webhooks.max": null,
      "history.retentionDays": null,
      ...ALL_FEATURES_ON,
    } as Record<EntitlementKey, EntitlementValue>,
  },
  {
    id: "plan_scale_v1",
    code: "scale",
    version: 1,
    name: "Scale",
    description: "Highest standard limits with guided onboarding.",
    trialDays: 0,
    isPublic: true,
    sortOrder: 4,
    prices: [
      { interval: "YEAR", amount: 96000, compareAtAmount: 120000 },
      { interval: "MONTH", amount: 10000, compareAtAmount: null },
    ],
    entitlements: {
      "members.max": 20,
      "channels.max": 20,
      "workspaces.max": 5,
      "teams.max": null,
      "ai.actions.monthly": 50000,
      "ai.tokens.monthly": null,
      "knowledge.entries.max": 1000,
      "knowledge.documents.max": 1000,
      "knowledge.storage.bytes": 10737418240,
      "automation.rules.max": null,
      "webhooks.max": null,
      "history.retentionDays": null,
      ...ALL_FEATURES_ON,
    } as Record<EntitlementKey, EntitlementValue>,
  },
  {
    id: "plan_internal_v1",
    code: "internal",
    version: 1,
    name: "Internal",
    description: "Nepal Tech internal / testing — unlimited, not sold.",
    trialDays: 0,
    isPublic: false,
    sortOrder: 99,
    prices: [
      { interval: "YEAR", amount: 0, compareAtAmount: null },
      { interval: "MONTH", amount: 0, compareAtAmount: null },
    ],
    entitlements: {
      "members.max": null,
      "channels.max": null,
      "workspaces.max": null,
      "teams.max": null,
      "ai.actions.monthly": null,
      "ai.tokens.monthly": null,
      "knowledge.entries.max": null,
      "knowledge.documents.max": null,
      "knowledge.storage.bytes": null,
      "automation.rules.max": null,
      "webhooks.max": null,
      "history.retentionDays": null,
      ...ALL_FEATURES_ON,
    } as Record<EntitlementKey, EntitlementValue>,
  },
];

export const INTERNAL_PLAN_ID = "plan_internal_v1";
