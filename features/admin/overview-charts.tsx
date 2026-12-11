"use client";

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
import type {
  GrowthPoint,
  MessageTrendPoint,
} from "@/services/platform-analytics.service";

/**
 * Superadmin overview charts — same visual language as the customer
 * dashboard (features/dashboard/volume-chart.tsx and the analytics
 * page): chart tokens, brand provider colors, no shadows.
 */

export function MessageTrendChart({ data }: { data: MessageTrendPoint[] }) {
  return (
    <div
      className="h-64 w-full min-w-0"
      role="img"
      aria-label="Message volume, incoming and outgoing, last 14 days"
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
          <defs>
            <linearGradient id="adminIncomingFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.28} />
              <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border" />
          <XAxis dataKey="day" tickLine={false} axisLine={false} tick={{ fontSize: 12 }} />
          <YAxis
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 12 }}
            allowDecimals={false}
          />
          <Tooltip />
          <Area
            type="monotone"
            dataKey="incoming"
            name="Incoming"
            stroke="var(--chart-1)"
            strokeWidth={2}
            fill="url(#adminIncomingFill)"
          />
          <Area
            type="monotone"
            dataKey="outgoing"
            name="Outgoing"
            stroke="var(--chart-3)"
            strokeWidth={2}
            fill="transparent"
          />
        </AreaChart>
      </ResponsiveContainer>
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
      <p className="text-muted-foreground py-10 text-center text-sm">
        No conversations started in the last 30 days.
      </p>
    );
  }
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:flex-wrap">
      <div
        className="h-52 w-52 shrink-0"
        role="img"
        aria-label="Pie chart: conversations by channel provider, last 30 days"
      >
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Tooltip />
            <Pie
              data={data.map((entry) => ({
                ...entry,
                label: PROVIDER_META[entry.provider].shortLabel,
              }))}
              dataKey="conversations"
              nameKey="label"
              innerRadius={55}
              outerRadius={85}
              paddingAngle={2}
            >
              {data.map((entry) => (
                <Cell key={entry.provider} fill={PROVIDER_META[entry.provider].color} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
      </div>
      <ul className="w-full min-w-0 flex-1 space-y-2 text-sm">
        {data.map((entry) => (
          <li key={entry.provider} className="flex items-center gap-2">
            <span
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: PROVIDER_META[entry.provider].color }}
            />
            <span className="min-w-0 flex-1 truncate">
              {PROVIDER_META[entry.provider].shortLabel}
            </span>
            <span className="font-medium tabular-nums">
              {entry.conversations.toLocaleString("en-US")}
            </span>
            <span className="text-muted-foreground w-12 text-right tabular-nums">
              {Math.round((entry.conversations / total) * 100)}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GrowthChart({ data }: { data: GrowthPoint[] }) {
  const total = data.reduce(
    (sum, point) => sum + point.organizations + point.workspaces + point.users,
    0,
  );
  if (total === 0) {
    return (
      <p className="text-muted-foreground py-10 text-center text-sm">
        No new organizations, workspaces or users in the last 8 weeks.
      </p>
    );
  }
  return (
    <div
      className="h-64 w-full min-w-0"
      role="img"
      aria-label="Growth per week: new organizations, workspaces and users, last 8 weeks"
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border" />
          <XAxis dataKey="week" tickLine={false} axisLine={false} tick={{ fontSize: 12 }} />
          <YAxis
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 12 }}
            allowDecimals={false}
          />
          <Tooltip />
          <Bar
            dataKey="organizations"
            name="Organizations"
            fill="var(--chart-1)"
            radius={[4, 4, 0, 0]}
          />
          <Bar
            dataKey="workspaces"
            name="Workspaces"
            fill="var(--chart-2)"
            radius={[4, 4, 0, 0]}
          />
          <Bar dataKey="users" name="Users" fill="var(--chart-4)" radius={[4, 4, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
