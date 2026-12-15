import { Skeleton } from "@/components/ui/skeleton";

/**
 * Loading skeletons for admin pages, shaped like the real content
 * (rounded-2xl bordered cards, no shadows) so the layout does not
 * jump when data lands. Toolbars/headers stay mounted outside these.
 */

function SkeletonRow() {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 sm:px-5">
      <Skeleton className="size-8 shrink-0 rounded-lg" />
      <span className="min-w-0 flex-1 basis-48">
        <Skeleton className="h-4 w-2/5 max-w-56" />
        <Skeleton className="mt-1.5 h-3 w-1/4 max-w-32" />
      </span>
      <Skeleton className="h-3 w-24 shrink-0" />
      <Skeleton className="h-8 w-20 shrink-0 rounded-md" />
    </li>
  );
}

/** Card list (organizations / workspaces style): one bordered card
 * with divided rows. */
export function AdminListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <section
      className="bg-card overflow-hidden rounded-2xl border"
      aria-label="Loading list"
      aria-busy="true"
    >
      <div className="bg-muted/30 flex items-center gap-3 border-b px-4 py-3.5 sm:px-5">
        <Skeleton className="size-9 shrink-0 rounded-xl" />
        <span className="min-w-0 flex-1">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="mt-1.5 h-4 w-40" />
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
      className="bg-card overflow-hidden rounded-2xl border"
      aria-label="Loading table"
      aria-busy="true"
    >
      <div className="bg-muted/30 flex items-center gap-6 border-b px-4 py-2.5 sm:px-5">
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

/** Stat/card grid (overview / usage / plans style). */
export function AdminCardsSkeleton({ cards = 4 }: { cards?: number }) {
  return (
    <section
      className="grid grid-cols-2 gap-3 xl:grid-cols-4"
      aria-label="Loading cards"
      aria-busy="true"
    >
      {Array.from({ length: cards }, (_, index) => (
        <div key={index} className="bg-card rounded-2xl border p-4">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="mt-2.5 h-7 w-16" />
          <Skeleton className="mt-2 h-3 w-28 max-w-full" />
        </div>
      ))}
    </section>
  );
}

/** Detail page (subscription detail style): header card + sections. */
export function AdminDetailSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-label="Loading details" aria-busy="true">
      <section className="bg-card rounded-2xl border p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Skeleton className="size-10 shrink-0 rounded-xl" />
          <span className="min-w-0 flex-1">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="mt-1.5 h-5 w-56 max-w-full" />
          </span>
          <Skeleton className="h-6 w-24 shrink-0 rounded-full" />
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
        </div>
      </section>
      <section className="bg-card rounded-2xl border p-4 sm:p-5">
        <Skeleton className="h-4 w-40" />
        <div className="mt-4 flex flex-col gap-3">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </section>
      <section className="bg-card rounded-2xl border p-4 sm:p-5">
        <Skeleton className="h-4 w-32" />
        <div className="mt-4 flex flex-col gap-3">
          <Skeleton className="h-9 w-full rounded-md" />
          <Skeleton className="h-9 w-full rounded-md" />
        </div>
      </section>
    </div>
  );
}
