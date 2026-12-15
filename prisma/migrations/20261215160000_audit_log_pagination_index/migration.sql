-- Audit log pagination (2026-12-15): /admin/audit pages the full
-- PlatformAuditLog history server-side in createdAt desc, id desc
-- order. Replace the single-column createdAt index with the
-- composite so page queries (and the same-conditions count) stay
-- index-ordered as the trail grows. The action index already
-- exists for the action filter; ILIKE search does not use btree.
DROP INDEX IF EXISTS "PlatformAuditLog_createdAt_idx";
CREATE INDEX IF NOT EXISTS "PlatformAuditLog_createdAt_id_idx"
  ON "PlatformAuditLog" ("createdAt" DESC, "id" DESC);
