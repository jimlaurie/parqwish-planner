"use client";

// ==================== QUICK TRIP DIALOG ====================
// "+ New Trip › For a day you choose": a name and a day for one of the five
// quick trips (shared/quick-trips.ts, the same ones as Pal's Dream › Quick
// trip). The name follows the day until it's typed over; a Special Event's
// starts as that day's ticketed event, from the park hours.

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import DialogOverlay from "@/components/DialogOverlay";
import { getParkHours } from "@/lib/park-data";
import { localToday } from "@/lib/trip-selection";
import {
  eventNote, MAX_TRIP_NAME, quickTripStartName, quickTripType, ticketedEvent, type QuickTripKind, type TicketedEvent,
} from "@shared/quick-trips";
import { newTripProblem } from "@shared/new-trip";

interface QuickTripDialogProps {
  /** The quick trip being made; null when the dialog is closed */
  kind: QuickTripKind | null;
  onMake: (kind: QuickTripKind, name: string, date: string) => Promise<void>;
  onClose: () => void;
}

/** The day's ticketed event: undefined while it's looked up, null when the day's hours weren't found. */
function useTicketedEvent(date: string | null): TicketedEvent | null | undefined {
  const [found, setFound] = useState<{ date: string; event: TicketedEvent | null } | null>(null);
  useEffect(() => {
    if (!date) return;
    let cancelled = false;
    getParkHours(date)
      .catch((err) => { console.warn("[QuickTripDialog] park hours didn't load:", err); return null; })
      .then((hours) => { if (!cancelled) setFound({ date, event: hours ? ticketedEvent(hours) : null }); });
    return () => { cancelled = true; };
  }, [date]);
  return found?.date === date ? found?.event : undefined;
}

export default function QuickTripDialog({ kind, onMake, onClose }: QuickTripDialogProps) {
  useEffect(() => {
    if (!kind) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [kind, onClose]);

  return (
    <AnimatePresence>
      {kind && (
        <DialogOverlay
          className="fixed inset-0 z-50 flex items-center justify-center px-4"
          style={{ backgroundColor: "var(--color-overlay)", willChange: "opacity" }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
        >
          <motion.div
            className="w-full max-w-md rounded-2xl p-6 border border-white/10"
            style={{ backgroundColor: "var(--color-bg-card)", willChange: "transform, opacity" }}
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            transition={{ type: "spring", stiffness: 300, damping: 25 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="quick-trip-title"
          >
            <QuickTripForm kind={kind} onMake={onMake} onClose={onClose} />
          </motion.div>
        </DialogOverlay>
      )}
    </AnimatePresence>
  );
}

const FIELD = "w-full rounded-lg px-3 py-2.5 text-sm outline-none border border-white/10 focus:border-[var(--color-gold)] transition-colors";
const FIELD_STYLE = { backgroundColor: "var(--color-bg-deep)", color: "var(--color-text-primary)" };

function QuickTripForm({ kind, onMake, onClose }: QuickTripDialogProps & { kind: QuickTripKind }) {
  const [date, setDate] = useState(localToday);
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { label, detail } = quickTripType(kind);
  const event = useTicketedEvent(kind === "event" && date ? date : null);
  const name = typed ?? (date ? quickTripStartName(kind, date, event ?? null) : "");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const wrong = newTripProblem(name, date, date);
    setProblem(wrong);
    if (wrong || busy) return;
    setBusy(true);
    try {
      await onMake(kind, name.trim(), date);
    } catch (err) {
      console.error("[QuickTripDialog] couldn't make the trip:", err);
      setProblem("The trip couldn't be saved. Try again.");
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div>
        <h2 id="quick-trip-title" className="text-xl font-bold mb-1" style={{ color: "var(--color-heading)" }}>{label}</h2>
        <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>{detail}</p>
      </div>
      <label className="flex flex-col gap-1 text-xs" style={{ color: "var(--color-text-secondary)" }}>
        Trip name
        <input type="text" autoFocus value={name} maxLength={MAX_TRIP_NAME} className={FIELD} style={FIELD_STYLE}
               onFocus={(e) => e.target.select()} onChange={(e) => setTyped(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-xs" style={{ color: "var(--color-text-secondary)" }}>
        Day
        <input type="date" value={date} className={FIELD} style={FIELD_STYLE} onChange={(e) => setDate(e.target.value)} />
      </label>
      {kind === "event" && date && event !== undefined && (
        <p className="text-xs" role="status" style={{ color: "var(--color-text-muted)" }}>{eventNote(event)}</p>
      )}
      {problem && <p className="text-sm" role="alert" style={{ color: "var(--color-error)" }}>{problem}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} style={{ color: "var(--color-text-secondary)" }}
                className="px-4 py-2 rounded-full text-sm font-medium cursor-pointer transition-colors duration-200 hover:bg-white/5">
          Cancel
        </button>
        <button type="submit" disabled={busy} style={{ backgroundColor: "var(--color-gold)", color: "var(--color-purple-dark)" }}
                className="px-5 py-2 rounded-full text-sm font-semibold cursor-pointer disabled:opacity-60">
          Make Trip
        </button>
      </div>
    </form>
  );
}
