import type { ReactNode } from "react";

import { AdminSidebar } from "@/components/layout/admin-sidebar";
import { AdminQueryProvider } from "@/features/admin/query-provider";
import { requirePlatformAdminPage } from "@/lib/platform-admin";

/**
 * Superadmin console shell (Phase A). Deliberately OUTSIDE the
 * (dashboard) group: that layout is workspace-scoped (active workspace,
 * unread counts, customer sidebar), while the platform admin works
 * across all customers and must reach this console even with no
 * workspace of their own.
 *
 * Customers never learn /admin exists: proxy.ts runs the real
 * platform-admin check before streaming and rewrites non-admins to
 * the not-found route (a genuine 404), and this layout guard plus a
 * guard at the top of every admin page are defense in depth.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const admin = await requirePlatformAdminPage();

  return (
    <AdminQueryProvider>
      <div className="flex min-h-dvh w-full flex-col md:flex-row">
        <AdminSidebar admin={{ name: admin.name, email: admin.email }} />
        <div className="bg-muted/30 flex min-w-0 flex-1 flex-col">
          {/* One content measure for every admin page: full width on
              small screens, capped so tables/charts stay scannable
              on wide monitors. Pages own their inner gap rhythm. */}
          <main className="mx-auto w-full max-w-[1440px] min-w-0 flex-1 overflow-x-clip px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
            {children}
          </main>
        </div>
      </div>
    </AdminQueryProvider>
  );
}
