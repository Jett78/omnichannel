-- Phase C: plans & subscriptions (shadow mode — compute/display only,
-- enforcement is Phase D). Subscriptions attach to Organization;
-- published plans are immutable (clone to a new version to change).
-- Entitlement keys are fixed in code (lib/entitlements.ts); values
-- live in PlanEntitlement rows. Launch-plan rows below are generated
-- from lib/plans/launch-plans.ts — keep them in sync via that module.

CREATE TYPE "PlanStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
CREATE TYPE "BillingInterval" AS ENUM ('MONTH', 'YEAR');
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'READ_ONLY', 'SUSPENDED', 'CANCELLED');
CREATE TYPE "EnforcementMode" AS ENUM ('SHADOW', 'SOFT', 'HARD');

CREATE TABLE "Plan" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "PlanStatus" NOT NULL DEFAULT 'DRAFT',
    "trialDays" INTEGER NOT NULL DEFAULT 0,
    "isPublic" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Plan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PlanPrice" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'NPR',
    "interval" "BillingInterval" NOT NULL,
    "amount" INTEGER NOT NULL,
    "compareAtAmount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanPrice_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PlanEntitlement" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,

    CONSTRAINT "PlanEntitlement_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
    "billingInterval" "BillingInterval" NOT NULL DEFAULT 'YEAR',
    "enforcementMode" "EnforcementMode" NOT NULL DEFAULT 'SHADOW',
    "currentPeriodStart" TIMESTAMP(3),
    "currentPeriodEnd" TIMESTAMP(3),
    "trialEndsAt" TIMESTAMP(3),
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SubscriptionAddon" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SubscriptionAddon_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EntitlementOverride" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "createdByAdminId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EntitlementOverride_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Plan_code_version_key" ON "Plan"("code", "version");
CREATE INDEX "Plan_status_sortOrder_idx" ON "Plan"("status", "sortOrder");
CREATE UNIQUE INDEX "PlanPrice_planId_currency_interval_key" ON "PlanPrice"("planId", "currency", "interval");
CREATE UNIQUE INDEX "PlanEntitlement_planId_key_key" ON "PlanEntitlement"("planId", "key");
CREATE INDEX "Subscription_organizationId_status_idx" ON "Subscription"("organizationId", "status");
CREATE INDEX "Subscription_planId_idx" ON "Subscription"("planId");
CREATE UNIQUE INDEX "SubscriptionAddon_subscriptionId_key_key" ON "SubscriptionAddon"("subscriptionId", "key");
CREATE INDEX "EntitlementOverride_organizationId_key_idx" ON "EntitlementOverride"("organizationId", "key");
CREATE INDEX "EntitlementOverride_workspaceId_idx" ON "EntitlementOverride"("workspaceId");

ALTER TABLE "PlanPrice" ADD CONSTRAINT "PlanPrice_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlanEntitlement" ADD CONSTRAINT "PlanEntitlement_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- RESTRICT: an organization/plan with subscription history cannot be
-- deleted out from under its billing record.
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SubscriptionAddon" ADD CONSTRAINT "SubscriptionAddon_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EntitlementOverride" ADD CONSTRAINT "EntitlementOverride_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EntitlementOverride" ADD CONSTRAINT "EntitlementOverride_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Launch plans (generated from lib/plans/launch-plans.ts).
INSERT INTO "Plan" ("id","code","version","name","description","status","trialDays","isPublic","sortOrder","createdAt","updatedAt") VALUES ('plan_starter_v1','starter',1,'Starter','Shared inbox for a small team getting started.','PUBLISHED',7,true,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanPrice" ("id","planId","currency","interval","amount","compareAtAmount","createdAt","updatedAt") VALUES ('plan_starter_v1_price_year','plan_starter_v1','NPR','YEAR',24000,30000,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanPrice" ("id","planId","currency","interval","amount","compareAtAmount","createdAt","updatedAt") VALUES ('plan_starter_v1_price_month','plan_starter_v1','NPR','MONTH',2500,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_members_max','plan_starter_v1','members.max','2'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_channels_max','plan_starter_v1','channels.max','3'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_workspaces_max','plan_starter_v1','workspaces.max','1'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_teams_max','plan_starter_v1','teams.max','1'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_ai_actions_monthly','plan_starter_v1','ai.actions.monthly','200'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_ai_tokens_monthly','plan_starter_v1','ai.tokens.monthly','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_knowledge_entries_max','plan_starter_v1','knowledge.entries.max','10'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_knowledge_documents_max','plan_starter_v1','knowledge.documents.max','5'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_knowledge_storage_bytes','plan_starter_v1','knowledge.storage.bytes','52428800'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_automation_rules_max','plan_starter_v1','automation.rules.max','5'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_webhooks_max','plan_starter_v1','webhooks.max','0'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_history_retentionDays','plan_starter_v1','history.retentionDays','90'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_ai_assistant_enabled','plan_starter_v1','ai.assistant.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_ai_autoReply_enabled','plan_starter_v1','ai.autoReply.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_ai_byok_enabled','plan_starter_v1','ai.byok.enabled','false'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_ai_storeGrounding_enabled','plan_starter_v1','ai.storeGrounding.enabled','false'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_automation_enabled','plan_starter_v1','automation.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_webhooks_enabled','plan_starter_v1','webhooks.enabled','false'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_storeConnection_enabled','plan_starter_v1','storeConnection.enabled','false'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_whatsapp_templates_enabled','plan_starter_v1','whatsapp.templates.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_analytics_advanced','plan_starter_v1','analytics.advanced','false'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_starter_v1_data_export_enabled','plan_starter_v1','data.export.enabled','false'::jsonb);
INSERT INTO "Plan" ("id","code","version","name","description","status","trialDays","isPublic","sortOrder","createdAt","updatedAt") VALUES ('plan_pro_v1','pro',1,'Pro','For growing teams that need integrations and full history.','PUBLISHED',7,true,2,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanPrice" ("id","planId","currency","interval","amount","compareAtAmount","createdAt","updatedAt") VALUES ('plan_pro_v1_price_year','plan_pro_v1','NPR','YEAR',32000,40000,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanPrice" ("id","planId","currency","interval","amount","compareAtAmount","createdAt","updatedAt") VALUES ('plan_pro_v1_price_month','plan_pro_v1','NPR','MONTH',3333,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_members_max','plan_pro_v1','members.max','8'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_channels_max','plan_pro_v1','channels.max','8'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_workspaces_max','plan_pro_v1','workspaces.max','1'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_teams_max','plan_pro_v1','teams.max','5'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_ai_actions_monthly','plan_pro_v1','ai.actions.monthly','2000'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_ai_tokens_monthly','plan_pro_v1','ai.tokens.monthly','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_knowledge_entries_max','plan_pro_v1','knowledge.entries.max','50'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_knowledge_documents_max','plan_pro_v1','knowledge.documents.max','50'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_knowledge_storage_bytes','plan_pro_v1','knowledge.storage.bytes','524288000'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_automation_rules_max','plan_pro_v1','automation.rules.max','50'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_webhooks_max','plan_pro_v1','webhooks.max','5'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_history_retentionDays','plan_pro_v1','history.retentionDays','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_ai_assistant_enabled','plan_pro_v1','ai.assistant.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_ai_autoReply_enabled','plan_pro_v1','ai.autoReply.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_ai_byok_enabled','plan_pro_v1','ai.byok.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_ai_storeGrounding_enabled','plan_pro_v1','ai.storeGrounding.enabled','false'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_automation_enabled','plan_pro_v1','automation.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_webhooks_enabled','plan_pro_v1','webhooks.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_storeConnection_enabled','plan_pro_v1','storeConnection.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_whatsapp_templates_enabled','plan_pro_v1','whatsapp.templates.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_analytics_advanced','plan_pro_v1','analytics.advanced','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_pro_v1_data_export_enabled','plan_pro_v1','data.export.enabled','false'::jsonb);
INSERT INTO "Plan" ("id","code","version","name","description","status","trialDays","isPublic","sortOrder","createdAt","updatedAt") VALUES ('plan_growth_v1','growth',1,'Growth','Store-grounded AI replies and room to scale.','PUBLISHED',7,true,3,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanPrice" ("id","planId","currency","interval","amount","compareAtAmount","createdAt","updatedAt") VALUES ('plan_growth_v1_price_year','plan_growth_v1','NPR','YEAR',57600,72000,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanPrice" ("id","planId","currency","interval","amount","compareAtAmount","createdAt","updatedAt") VALUES ('plan_growth_v1_price_month','plan_growth_v1','NPR','MONTH',6000,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_members_max','plan_growth_v1','members.max','12'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_channels_max','plan_growth_v1','channels.max','12'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_workspaces_max','plan_growth_v1','workspaces.max','2'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_teams_max','plan_growth_v1','teams.max','10'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_ai_actions_monthly','plan_growth_v1','ai.actions.monthly','10000'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_ai_tokens_monthly','plan_growth_v1','ai.tokens.monthly','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_knowledge_entries_max','plan_growth_v1','knowledge.entries.max','200'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_knowledge_documents_max','plan_growth_v1','knowledge.documents.max','200'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_knowledge_storage_bytes','plan_growth_v1','knowledge.storage.bytes','2147483648'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_automation_rules_max','plan_growth_v1','automation.rules.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_webhooks_max','plan_growth_v1','webhooks.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_history_retentionDays','plan_growth_v1','history.retentionDays','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_ai_assistant_enabled','plan_growth_v1','ai.assistant.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_ai_autoReply_enabled','plan_growth_v1','ai.autoReply.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_ai_byok_enabled','plan_growth_v1','ai.byok.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_ai_storeGrounding_enabled','plan_growth_v1','ai.storeGrounding.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_automation_enabled','plan_growth_v1','automation.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_webhooks_enabled','plan_growth_v1','webhooks.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_storeConnection_enabled','plan_growth_v1','storeConnection.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_whatsapp_templates_enabled','plan_growth_v1','whatsapp.templates.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_analytics_advanced','plan_growth_v1','analytics.advanced','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_growth_v1_data_export_enabled','plan_growth_v1','data.export.enabled','true'::jsonb);
INSERT INTO "Plan" ("id","code","version","name","description","status","trialDays","isPublic","sortOrder","createdAt","updatedAt") VALUES ('plan_scale_v1','scale',1,'Scale','Highest standard limits with guided onboarding.','PUBLISHED',0,true,4,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanPrice" ("id","planId","currency","interval","amount","compareAtAmount","createdAt","updatedAt") VALUES ('plan_scale_v1_price_year','plan_scale_v1','NPR','YEAR',96000,120000,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanPrice" ("id","planId","currency","interval","amount","compareAtAmount","createdAt","updatedAt") VALUES ('plan_scale_v1_price_month','plan_scale_v1','NPR','MONTH',10000,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_members_max','plan_scale_v1','members.max','20'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_channels_max','plan_scale_v1','channels.max','20'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_workspaces_max','plan_scale_v1','workspaces.max','5'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_teams_max','plan_scale_v1','teams.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_ai_actions_monthly','plan_scale_v1','ai.actions.monthly','50000'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_ai_tokens_monthly','plan_scale_v1','ai.tokens.monthly','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_knowledge_entries_max','plan_scale_v1','knowledge.entries.max','1000'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_knowledge_documents_max','plan_scale_v1','knowledge.documents.max','1000'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_knowledge_storage_bytes','plan_scale_v1','knowledge.storage.bytes','10737418240'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_automation_rules_max','plan_scale_v1','automation.rules.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_webhooks_max','plan_scale_v1','webhooks.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_history_retentionDays','plan_scale_v1','history.retentionDays','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_ai_assistant_enabled','plan_scale_v1','ai.assistant.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_ai_autoReply_enabled','plan_scale_v1','ai.autoReply.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_ai_byok_enabled','plan_scale_v1','ai.byok.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_ai_storeGrounding_enabled','plan_scale_v1','ai.storeGrounding.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_automation_enabled','plan_scale_v1','automation.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_webhooks_enabled','plan_scale_v1','webhooks.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_storeConnection_enabled','plan_scale_v1','storeConnection.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_whatsapp_templates_enabled','plan_scale_v1','whatsapp.templates.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_analytics_advanced','plan_scale_v1','analytics.advanced','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_scale_v1_data_export_enabled','plan_scale_v1','data.export.enabled','true'::jsonb);
INSERT INTO "Plan" ("id","code","version","name","description","status","trialDays","isPublic","sortOrder","createdAt","updatedAt") VALUES ('plan_internal_v1','internal',1,'Internal','Nepal Tech internal / testing — unlimited, not sold.','PUBLISHED',0,false,99,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanPrice" ("id","planId","currency","interval","amount","compareAtAmount","createdAt","updatedAt") VALUES ('plan_internal_v1_price_year','plan_internal_v1','NPR','YEAR',0,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanPrice" ("id","planId","currency","interval","amount","compareAtAmount","createdAt","updatedAt") VALUES ('plan_internal_v1_price_month','plan_internal_v1','NPR','MONTH',0,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_members_max','plan_internal_v1','members.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_channels_max','plan_internal_v1','channels.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_workspaces_max','plan_internal_v1','workspaces.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_teams_max','plan_internal_v1','teams.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_ai_actions_monthly','plan_internal_v1','ai.actions.monthly','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_ai_tokens_monthly','plan_internal_v1','ai.tokens.monthly','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_knowledge_entries_max','plan_internal_v1','knowledge.entries.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_knowledge_documents_max','plan_internal_v1','knowledge.documents.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_knowledge_storage_bytes','plan_internal_v1','knowledge.storage.bytes','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_automation_rules_max','plan_internal_v1','automation.rules.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_webhooks_max','plan_internal_v1','webhooks.max','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_history_retentionDays','plan_internal_v1','history.retentionDays','null'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_ai_assistant_enabled','plan_internal_v1','ai.assistant.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_ai_autoReply_enabled','plan_internal_v1','ai.autoReply.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_ai_byok_enabled','plan_internal_v1','ai.byok.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_ai_storeGrounding_enabled','plan_internal_v1','ai.storeGrounding.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_automation_enabled','plan_internal_v1','automation.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_webhooks_enabled','plan_internal_v1','webhooks.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_storeConnection_enabled','plan_internal_v1','storeConnection.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_whatsapp_templates_enabled','plan_internal_v1','whatsapp.templates.enabled','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_analytics_advanced','plan_internal_v1','analytics.advanced','true'::jsonb);
INSERT INTO "PlanEntitlement" ("id","planId","key","value") VALUES ('plan_internal_v1_data_export_enabled','plan_internal_v1','data.export.enabled','true'::jsonb);

-- Every existing organization starts on the Internal plan (ACTIVE,
-- SHADOW) so shadow reporting has a baseline and nobody is silently
-- put on a paid plan. The superadmin moves customers onto real plans
-- from /admin/subscriptions.
INSERT INTO "Subscription" ("id", "organizationId", "planId", "status", "billingInterval", "enforcementMode", "currentPeriodStart", "createdAt", "updatedAt")
SELECT 'sub_internal_' || "id", "id", 'plan_internal_v1', 'ACTIVE', 'YEAR', 'SHADOW', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Organization";
