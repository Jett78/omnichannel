"use client";

import { MessagesSquare, TrendingUp, type LucideIcon } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { PROVIDER_META } from "@/components/channel-icon";
import type { Provider } from "@/generated/prisma/client";
import { cn } from "@/lib/utils";
import type { GrowthPoint, MessageTrendPoint } from "@/services/platform-analytics.service";

/**
 * Superadmin overview charts — chart tokens (indigo primary, amber
 * brand, supporting hues), flat bordered tooltips, no shadows.
 * Every chart carries a visible legend (series are never identified
 * by colour alone in a tooltip) and an icon empty state sized to
 * the chart it replaces, so cards do not change height.
 */

const AXIS_TICK = { fontSize: 11, fill: "var(--muted-foreground)" } as const;

const TOOLTIP_PROPS = {
  cursor: { fill: "var(--muted)", opacity: 0.5 },
  contentStyle: {
    backgroundColor: "var(--popover)",
    border: "1px solid var(--border)",
    borderRadius: 8,
    boxShadow: "none",
    color: "var(--popover-foreground)",
    fontSize: 12,
    padding: "8px 10px",
  },
  labelStyle: { color: "var(--muted-foreground)", fontWeight: 600, marginBottom: 4 },
  itemStyle: { color: "var(--popover-foreground)", padding: 0 },
  formatter: (value: unknown) => Number(value ?? 0).toLocaleString("en-US"),
} as const;

function compactTick(value: number) {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(
    value,
  );
}

function ChartLegend({ items }: { items: Array<{ label: string; color: string }> }) {
  return (
    <ul className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5" aria-label="Chart legend">
      {items.map((item) => (
        <li
          key={item.label}
          className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium"
        >
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: item.color }}
            aria-hidden="true"
          />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

export function ChartEmptyState({
  icon: Icon,
  message,
  className,
}: {
  icon: LucideIcon;
  message: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-64 flex-col items-center justify-center gap-2 px-4 text-center",
        className,
      )}
    >
      <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full">
        <Icon className="size-5" aria-hidden="true" />
      </span>
      <p className="text-muted-foreground max-w-xs text-sm">{message}</p>
    </div>
  );
}

export function MessageTrendChart({ data }: { data: MessageTrendPoint[] }) {
  const incoming = data.reduce((sum, point) => sum + point.incoming, 0);
  const outgoing = data.reduce((sum, point) => sum + point.outgoing, 0);
  if (incoming + outgoing === 0) {
    return <ChartEmptyState icon={MessagesSquare} message="No messages in the last 14 days." />;
  }
  return (
    <div className="min-w-0">
      <ChartLegend
        items={[
          { label: `Incoming · ${incoming.toLocaleString("en-US")}`, color: "var(--chart-1)" },
          { label: `Outgoing · ${outgoing.toLocaleString("en-US")}`, color: "var(--chart-3)" },
        ]}
      />
      <div
        className="h-64 w-full min-w-0"
        role="img"
        aria-label={`Message volume, last 14 days: ${incoming.toLocaleString("en-US")} incoming, ${outgoing.toLocaleString("en-US")} outgoing`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="adminIncomingFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.24} />
                <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.02} />
              </linearGradient>
              <linearGradient id="adminOutgoingFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--chart-3)" stopOpacity={0.16} />
                <stop offset="100%" stopColor="var(--chart-3)" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border" />
            <XAxis
              dataKey="day"
              tickLine={false}
              axisLine={false}
              tick={AXIS_TICK}
              tickMargin={8}
              minTickGap={28}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              tick={AXIS_TICK}
              tickMargin={4}
              width={40}
              allowDecimals={false}
              tickFormatter={compactTick}
            />
            <Tooltip {...TOOLTIP_PROPS} />
            <Area
              type="monotone"
              dataKey="incoming"
              name="Incoming"
              stroke="var(--chart-1)"
              strokeWidth={2}
              fill="url(#adminIncomingFill)"
              activeDot={{ r: 3, strokeWidth: 0 }}
            />
            <Area
              type="monotone"
              dataKey="outgoing"
              name="Outgoing"
              stroke="var(--chart-3)"
              strokeWidth={2}
              fill="url(#adminOutgoingFill)"
              activeDot={{ r: 3, strokeWidth: 0 }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export function ProviderDonut({
  data,
}: {
  data: Array<{ provider: Provider; conversations: number }>;
}) {
  const total = data.reduce((sum, entry) => sum + entry.conversations, 0);
  if (total === 0) {
    return (
      <ChartEmptyState
        icon={MessagesSquare}
        message="No conversations started in the last 30 days."
      />
    );
  }
  const sorted = [...data].sort((a, b) => b.conversations - a.conversations);
  return (
    <div className="flex min-h-64 flex-col items-center justify-center gap-5 sm:flex-row sm:flex-wrap">
      <div
        className="relative h-52 w-52 shrink-0"
        role="img"
        aria-label={`Conversations by channel, last 30 days: ${sorted
          .map(
            (entry) =>
              `${PROVIDER_META[entry.provider].shortLabel} ${entry.conversations.toLocaleString("en-US")}`,
          )
          .join(", ")}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Tooltip {...TOOLTIP_PROPS} />
            <Pie
              data={sorted.map((entry) => ({
                ...entry,
                label: PROVIDER_META[entry.provider].shortLabel,
              }))}
              dataKey="conversations"
              nameKey="label"
              innerRadius={58}
              outerRadius={86}
              paddingAngle={2}
              stroke="var(--card)"
              strokeWidth={2}
            >
              {sorted.map((entry) => (
                <Cell key={entry.provider} fill={PROVIDER_META[entry.provider].color} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <div
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
          aria-hidden="true"
        >
          <span className="text-xl font-semibold tracking-tight tabular-nums">
            {total.toLocaleString("en-US")}
          </span>
          <span className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
            Conversations
          </span>
        </div>
      </div>
      <ul className="w-full min-w-0 flex-1 space-y-1 text-sm sm:min-w-48">
        {sorted.map((entry) => {
          const share = (entry.conversations / total) * 100;
          return (
            <li
              key={entry.provider}
              className="hover:bg-muted/50 flex items-center gap-2 rounded-lg px-2 py-1.5"
            >
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: PROVIDER_META[entry.provider].color }}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">
                {PROVIDER_META[entry.provider].shortLabel}
              </span>
              <span className="font-medium tabular-nums">
                {entry.conversations.toLocaleString("en-US")}
              </span>
              <span className="text-muted-foreground w-12 text-right tabular-nums">
                {share > 0 && share < 1 ? "<1%" : `${Math.round(share)}%`}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function GrowthChart({ data }: { data: GrowthPoint[] }) {
  const totals = {
    organizations: data.reduce((sum, point) => sum + point.organizations, 0),
    workspaces: data.reduce((sum, point) => sum + point.workspaces, 0),
    users: data.reduce((sum, point) => sum + point.users, 0),
  };
  if (totals.organizations + totals.workspaces + totals.users === 0) {
    return (
      <ChartEmptyState
        icon={TrendingUp}
        message="No new organizations, workspaces or users in the last 8 weeks."
      />
    );
  }
  return (
    <div className="min-w-0">
      <ChartLegend
        items={[
          {
            label: `Organizations · ${totals.organizations.toLocaleString("en-US")}`,
            color: "var(--chart-1)",
          },
          {
            label: `Workspaces · ${totals.workspaces.toLocaleString("en-US")}`,
            color: "var(--chart-2)",
          },
          { label: `Users · ${totals.users.toLocaleString("en-US")}`, color: "var(--chart-4)" },
        ]}
      />
      <div
        className="h-64 w-full min-w-0"
        role="img"
        aria-label={`Growth, last 8 weeks: ${totals.organizations.toLocaleString("en-US")} new organizations, ${totals.workspaces.toLocaleString("en-US")} new workspaces, ${totals.users.toLocaleString("en-US")} new users`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }} barGap={2}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border" />
            <XAxis
              dataKey="week"
              tickLine={false}
              axisLine={false}
              tick={AXIS_TICK}
              tickMargin={8}
              minTickGap={20}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              tick={AXIS_TICK}
              tickMargin={4}
              width={40}
              allowDecimals={false}
              tickFormatter={compactTick}
            />
            <Tooltip {...TOOLTIP_PROPS} />
            <Bar
              dataKey="organizations"
              name="Organizations"
              fill="var(--chart-1)"
              radius={[3, 3, 0, 0]}
              maxBarSize={16}
            />
            <Bar
              dataKey="workspaces"
              name="Workspaces"
              fill="var(--chart-2)"
              radius={[3, 3, 0, 0]}
              maxBarSize={16}
            />
            <Bar
              dataKey="users"
              name="Users"
              fill="var(--chart-4)"
              radius={[3, 3, 0, 0]}
              maxBarSize={16}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
