/**
 * Slug derivation shared by server (workspace/organization creation,
 * admin workspace rename) and client (edit-dialog slug preview), so
 * the preview always matches what the server will store.
 */
export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
  return base.length >= 2 ? base : "workspace";
}
