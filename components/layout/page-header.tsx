import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  description,
  actions,
  className,
  variant = "default",
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  className?: string;
  variant?: "default" | "admin";
}) {
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-3", className)}>
      <div className="min-w-0">
        <h2 className={variant === "admin" ? "text-xl leading-tight font-semibold tracking-tight" : "text-[26px] leading-tight font-bold tracking-tight"}>{title}</h2>
        {description ? (
          <p className="text-muted-foreground mt-1 max-w-2xl text-sm">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}
