// What a park item's dates mean for the days being planned, on its card:
// "⚠️ Closed Feb 2–5 of your trip", or quietly "Last day Jan 10"
// (hooks/use-item-availability.ts).

import type { ItemNotice } from "@/hooks/use-item-availability";

export default function ItemNoticeLine({ notice, className = "" }: { notice?: ItemNotice | null; className?: string }) {
  if (!notice) return null;
  return (
    <p
      data-testid="item-notice"
      className={`text-[10px] font-medium ${className}`}
      style={{ color: notice.warn ? "var(--color-error)" : "var(--color-text-secondary)" }}
    >
      <span aria-hidden="true">{notice.warn ? "⚠️" : "🗓️"}</span> {notice.text}
    </p>
  );
}
