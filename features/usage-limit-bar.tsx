/**
 * Progress line under a usage-vs-limit row. Always rendered so rows
 * keep the same shape whether the limit is finite or unlimited:
 * finite limits fill by usage %, unlimited shows a muted full track
 * (no fake percentage).
 */
export function UsageLimitBar({
  label,
  used,
  limit,
}: {
  label: string;
  used: number | null | undefined;
  limit: number | boolean | null | undefined;
}) {
  const finite = typeof limit === "number";
  const percent = finite
    ? limit > 0 && typeof used === "number"
      ? Math.min(100, Math.round((used / limit) * 100))
      : typeof used === "number" && used > 0
        ? 100
        : 0
    : null;
  const over = finite && typeof used === "number" && used > limit;

  if (percent === null) {
    return (
      <div className="bg-muted mt-1.5 h-1.5 overflow-hidden rounded-full" aria-hidden="true">
        <div className="bg-primary/20 h-full w-full rounded-full" />
      </div>
    );
  }

  return (
    <div
      className="bg-muted mt-1.5 h-1.5 overflow-hidden rounded-full"
      role="progressbar"
      aria-label={`${label} usage`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <div
        className={
          over || percent >= 100
            ? "bg-destructive h-full rounded-full"
            : percent >= 80
              ? "h-full rounded-full bg-amber-500"
              : "bg-primary h-full rounded-full"
        }
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}
