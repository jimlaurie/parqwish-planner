"use client";

// ==================== PARK ALERT BANNER ====================
// The day's park alerts above the Plan page's timeline: changed hours found
// automatically, or an alert sent from Admin (weather, an early close).
// Data: src/lib/park-alert-data.ts; which apply: @shared/park-alerts.

import { alertsForDay, type ParkAlertLevel } from "@shared/park-alerts";
import { useParkAlerts } from "@/lib/park-alert-data";

const LOOK: Record<ParkAlertLevel, { icon: string; color: string; label: string }> = {
  urgent: { icon: "🚨", color: "var(--color-error)", label: "Urgent park alert" },
  important: { icon: "⚠️", color: "var(--color-warning)", label: "Park alert" },
  info: { icon: "ℹ️", color: "var(--color-info)", label: "Park news" },
};

export default function ParkAlertBanner({ date, resortId }: { date: string | null; resortId: string }) {
  const alerts = alertsForDay(useParkAlerts(), date ?? "", resortId);
  if (!date || alerts.length === 0) return null;
  return (
    <div className="w-full flex flex-col gap-2 mb-4" data-testid="park-alerts">
      {alerts.map((a) => {
        const look = LOOK[a.level];
        return (
          <div key={a.id} role={a.level === "urgent" ? "alert" : "status"} aria-label={look.label}
               className="flex items-start gap-3 rounded-xl px-4 py-3"
               style={{
                 backgroundColor: `color-mix(in srgb, ${look.color} 12%, var(--color-bg-card))`,
                 border: `1px solid color-mix(in srgb, ${look.color} 55%, transparent)`,
               }}>
            <span aria-hidden className="text-lg leading-6">{look.icon}</span>
            <div className="min-w-0">
              <p className="text-sm font-semibold" style={{ color: "var(--color-text-primary)" }}>{a.title}</p>
              {a.body && <p className="text-xs mt-0.5" style={{ color: "var(--color-text-muted)" }}>{a.body}</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
