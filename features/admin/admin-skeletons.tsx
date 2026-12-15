import { Skeleton } from "@/components/ui/skeleton";

/**
 * Loading skeletons for admin pages, shaped like the real content
 * (bordered rounded-xl cards, p-5 padding, no shadows) so the
 * layout does not jump when data lands. Toolbars/headers stay
 * mounted outside these. Each root announces itself once via
 * role="status"; the placeholder bars are decorative.
 */

function SkeletonRow() {
  return (
    <li className="flex items-center gap-3 px-4 py-3 sm:px-5" aria-hidden="true">
      <Skeleton className="size-8 shrink-0 rounded-lg" />
      <span className="min-w-0 flex-1">
        <Skeleton className="h-4 w-2/5 max-w-56" />
        <Skeleton className="mt-1.5 h-3 w-1/4 max-w-32" />
      </span>
      <Skeleton className="hidden h-3 w-24 shrink-0 sm:block" />
      <Skeleton className="hidden h-8 w-20 shrink-0 rounded-lg md:block" />
    </li>
  );
}

/** Card list (organizations / workspaces style): one bordered card
 * with divided rows. */
export function AdminListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <section
      className="bg-card overflow-hidden rounded-xl border"
      role="status"
      aria-label="Loading list"
      aria-busy="true"
    >
      <div className="flex items-center gap-3 border-b px-4 py-4 sm:px-5" aria-hidden="true">
        <Skeleton className="size-9 shrink-0 rounded-lg" />
        <span className="min-w-0 flex-1">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="mt-1.5 h-4 w-40 max-w-full" />
        </span>
        <Skeleton className="h-5 w-24 shrink-0 rounded-full" />
      </div>
      <ul className="divide-y">
        {Array.from({ length: rows }, (_, index) => (
          <SkeletonRow key={index} />
        ))}
      </ul>
    </section>
  );
}

/** Table (subscriptions / users style): header band + divided rows. */
export function AdminTableSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <section
      className="bg-card overflow-hidden rounded-xl border"
      role="status"
      aria-label="Loading table"
      aria-busy="true"
    >
      <div
        className="bg-muted/30 flex items-center gap-6 border-b px-4 py-3 sm:px-5"
        aria-hidden="true"
      >
        <Skeleton className="h-3 w-28" />
        <Skeleton className="hidden h-3 w-16 sm:block" />
        <Skeleton className="hidden h-3 w-16 md:block" />
        <Skeleton className="hidden h-3 w-20 lg:block" />
        <Skeleton className="ml-auto h-3 w-16" />
      </div>
      <ul className="divide-y">
        {Array.from({ length: rows }, (_, index) => (
          <SkeletonRow key={index} />
        ))}
      </ul>
    </section>
  );
}

/** Stat/card grid (overview KPI / plans style): label, value, hint. */
export function AdminCardsSkeleton({ cards = 4 }: { cards?: number }) {
  return (
    <section
      className="grid grid-cols-2 gap-3 xl:grid-cols-4"
      role="status"
      aria-label="Loading cards"
      aria-busy="true"
    >
      {Array.from({ length: cards }, (_, index) => (
        <div key={index} className="bg-card min-w-0 rounded-xl border p-5" aria-hidden="true">
          <Skeleton className="h-3 w-20 max-w-full" />
          <Skeleton className="mt-2.5 h-8 w-16" />
          <Skeleton className="mt-2 h-3 w-28 max-w-full" />
        </div>
      ))}
    </section>
  );
}

/** Detail page (subscription detail style): header card + sections. */
export function AdminDetailSkeleton() {
  return (
    <div
      className="flex flex-col gap-4"
      role="status"
      aria-label="Loading details"
      aria-busy="true"
    >
      <section className="bg-card rounded-xl border p-5" aria-hidden="true">
        <div className="flex flex-wrap items-center gap-3">
          <Skeleton className="size-10 shrink-0 rounded-lg" />
          <span className="min-w-0 flex-1">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="mt-1.5 h-5 w-56 max-w-full" />
          </span>
          <Skeleton className="h-6 w-24 shrink-0 rounded-full" />
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
        </div>
      </section>
      <section className="bg-card rounded-xl border p-5" aria-hidden="true">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="mt-2 h-3 w-64 max-w-full" />
        <div className="mt-5 flex flex-col gap-3">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </section>
      <section className="bg-card rounded-xl border p-5" aria-hidden="true">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="mt-2 h-3 w-56 max-w-full" />
        <div className="mt-5 flex flex-col gap-3">
          <Skeleton className="h-9 w-full rounded-lg" />
          <Skeleton className="h-9 w-full rounded-lg" />
        </div>
      </section>
    </div>
  );
}
