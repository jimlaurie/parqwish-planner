"use client";

// RenameNotice.tsx - a one-time note that two pages have new names (28 Nov 2026):
// the wishes page (/plan) is now "Pick" and the day page (/preview) is now
// "Plan". Labels only; the addresses stay. Shown to people who already have a
// trip (a new visitor never knew the old names), until they close it. A small
// card in the corner, so it never moves the page under someone's pointer.

import { useEffect, useState } from "react";
import db from "@/lib/db";

export const RENAME_NOTICE_KEY = "pwa-rename-notice-dismissed";

function dismissed(): boolean {
  try {
    return localStorage.getItem(RENAME_NOTICE_KEY) === "1";
  } catch {
    return true; // storage blocked: don't nag on every visit
  }
}

export default function RenameNotice() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (dismissed()) return;
    db.trips.count()
      .then((n) => setVisible(n > 0))
      .catch((err) => console.warn("[RenameNotice] couldn't count trips:", err));
  }, []);

  const close = () => {
    setVisible(false);
    try {
      localStorage.setItem(RENAME_NOTICE_KEY, "1");
    } catch (err) {
      console.warn("[RenameNotice] couldn't save the dismissal:", err);
    }
  };

  if (!visible) return null;

  return (
    <div
      role="status"
      aria-label="Two pages have new names"
      className="fixed right-4 max-w-xs rounded-xl px-4 py-3 shadow-lg flex gap-3 items-start"
      style={{
        zIndex: 9000,
        bottom: "calc(var(--mobile-tabbar-h, 0px) + 16px)",
        backgroundColor: "var(--color-bg-card)",
        border: "1px solid color-mix(in srgb, var(--color-gold) 45%, transparent)",
      }}
    >
      <p className="text-xs leading-relaxed" style={{ color: "var(--color-text-secondary)" }}>
        <span className="font-semibold" style={{ color: "var(--color-text-primary)" }}>New names. </span>
        <b>Pick</b> is where you pick your wishes (it was Plan). <b>Plan</b> is where you plan each day (it was Preview).
      </p>
      <button
        type="button"
        onClick={close}
        className="flex-shrink-0 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
        style={{ backgroundColor: "var(--color-gold)", color: "var(--color-bg-deep)" }}
      >
        Got it
      </button>
    </div>
  );
}
