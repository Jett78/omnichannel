"use client";

import { useState } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { NotificationPreferences as Preferences } from "@/lib/notification-preferences";

const PREFERENCES: Array<{
  id: keyof Preferences;
  label: string;
  description: string;
}> = [
  {
    id: "assigned",
    label: "Conversation assigned to me",
    description: "Get notified when a teammate assigns you a conversation.",
  },
  {
    id: "mentioned",
    label: "Mentions in internal notes",
    description: "Get notified when someone @mentions you in an internal note.",
  },
  {
    id: "unassigned",
    label: "Unassigned conversation waiting",
    description:
      "Get notified when a new conversation arrives, or a message lands in one nobody is assigned to yet.",
  },
];

type SaveState = "idle" | "saving" | "saved" | "error";

/**
 * Per-user notification preferences — persisted on the User row via
 * /api/notification-preferences and honored when notifications are created.
 */
export function NotificationPreferences({ initial }: { initial: Preferences }) {
  const [values, setValues] = useState<Preferences>(initial);
  const [saveState, setSaveState] = useState<SaveState>("idle");

  async function onToggle(id: keyof Preferences, checked: boolean) {
    const previous = values;
    setValues((prev) => ({ ...prev, [id]: checked }));
    setSaveState("saving");
    try {
      const res = await fetch("/api/notification-preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [id]: checked }),
      });
      if (!res.ok) throw new Error("save failed");
      const data: unknown = await res.json().catch(() => null);
      if (data && typeof data === "object" && "preferences" in data) {
        setValues((data as { preferences: Preferences }).preferences);
      }
      setSaveState("saved");
    } catch {
      setValues(previous);
      setSaveState("error");
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Notification preferences</CardTitle>
        <CardDescription>
          Choose which in-app notifications you receive. Changes save automatically and apply to
          new notifications right away.
          {saveState === "saving" ? " Saving…" : null}
          {saveState === "saved" ? " Saved." : null}
          {saveState === "error" ? (
            <span className="text-destructive"> Could not save — please try again.</span>
          ) : null}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col divide-y">
        {PREFERENCES.map((preference) => (
          <div key={preference.id} className="flex items-center justify-between gap-4 py-3">
            <div>
              <Label htmlFor={`pref-${preference.id}`}>{preference.label}</Label>
              <p className="text-muted-foreground text-xs">{preference.description}</p>
            </div>
            <Switch
              id={`pref-${preference.id}`}
              checked={values[preference.id]}
              onCheckedChange={(checked) => void onToggle(preference.id, checked)}
            />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
"use client";

import { useState } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

const PREFERENCES = [
  {
    id: "assigned",
    label: "Conversation assigned to me",
    description: "Get notified when a teammate assigns you a conversation.",
    defaultOn: true,
  },
  {
    id: "mentioned",
    label: "Mentions in internal notes",
    description: "Get notified when someone @mentions you.",
    defaultOn: true,
  },
  {
    id: "unassigned",
    label: "Unassigned conversation waiting",
    description: "Daily summary of conversations nobody has picked up.",
    defaultOn: false,
  },
] as const;

/** UI preview only — persisting preferences arrives in a later phase. */
export function NotificationPreferences() {
  const [values, setValues] = useState<Record<string, boolean>>(
    Object.fromEntries(PREFERENCES.map((p) => [p.id, p.defaultOn])),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Notification preferences</CardTitle>
        <CardDescription>
          Preferences UI preview — saving arrives in a later phase; toggles are not persisted yet.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col divide-y">
        {PREFERENCES.map((preference) => (
          <div key={preference.id} className="flex items-center justify-between gap-4 py-3">
            <div>
              <Label htmlFor={`pref-${preference.id}`}>{preference.label}</Label>
              <p className="text-muted-foreground text-xs">{preference.description}</p>
            </div>
            <Switch
              id={`pref-${preference.id}`}
              checked={values[preference.id] ?? false}
              onCheckedChange={(checked) =>
                setValues((prev) => ({ ...prev, [preference.id]: checked }))
              }
            />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
