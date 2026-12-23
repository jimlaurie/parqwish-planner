"use client";

// ==================== NEW TRIP MENU ====================
// The "+ New Trip" button's menu: Quick Trip (one click, from the starred
// default template or blank, dated today; stays on Home), the five quick trips
// for a day you choose (shared/quick-trips.ts, as in Pal 2.0), From Template
// (pick one), and Full Detail (the Edit Trip page as an unsaved draft). Used by the trip sidebar
// (opens upward) and the no-trips welcome card (opens downward). Drawn with
// fixed positioning from the trigger's position, so a scrolling sidebar
// can't clip it.

import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { QUICK_TRIPS, type QuickTripKind } from "@shared/quick-trips";

export interface NewTripActions {
  /** The starred default template's name, or null when none is starred. */
  defaultTemplateName: string | null;
  templateCount: number;
  onQuickTrip: () => void;
  onQuickTripFor: (kind: QuickTripKind) => void;
  onFromTemplate: () => void;
  onFullDetail: () => void;
}

interface TriggerProps {
  ref: Ref<HTMLButtonElement>;
  onClick: () => void;
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
}

interface NewTripMenuProps extends NewTripActions {
  placement: "up" | "down";
  /** Renders the button that opens the menu, spreading these props onto it. */
  trigger: (props: TriggerProps) => ReactNode;
}

interface MenuItem {
  id: string;
  icon: string;
  label: string;
  detail: string;
  disabled?: boolean;
  /** One line, under a heading: the quick trips for a day */
  small?: boolean;
  run: () => void;
}

const MENU_WIDTH = 280;
const MENU_HEIGHT = 400; // about what it needs to show every choice
const QUICK_ICONS: Record<QuickTripKind, string> = {
  pop: "\u{1F44B}", collections: "\u{1F4CC}", shopping: "\u{1F6CD}\uFE0F", dining: "\u{1F37D}\uFE0F", event: "\u{1F389}",
};

function menuItems(a: NewTripActions): MenuItem[] {
  return [
    {
      id: "quick", icon: "⚡", label: "Quick Trip", run: a.onQuickTrip,
      detail: a.defaultTemplateName ? `From “${a.defaultTemplateName}”, starting today` : "Blank, starting today",
    },
    ...QUICK_TRIPS.map((t) => ({
      id: t.kind, icon: QUICK_ICONS[t.kind], label: t.label, detail: t.detail, small: true, run: () => a.onQuickTripFor(t.kind),
    })),
    {
      id: "template", icon: "\u{1F4CB}", label: "From Template", run: a.onFromTemplate, disabled: a.templateCount === 0,
      detail: a.templateCount === 0
        ? "No templates yet (save one from a trip’s editor)"
        : `Choose from your ${a.templateCount} template${a.templateCount === 1 ? "" : "s"}`,
    },
    { id: "full", icon: "\u{1F4DD}", label: "Full Detail", run: a.onFullDetail, detail: "Every detail on one page, saved when you\u2019re ready" },
  ];
}

/** Where to draw the menu: beside the trigger, kept on screen. */
function menuPosition(trigger: DOMRect, placement: "up" | "down"): React.CSSProperties {
  const width = Math.max(trigger.width, MENU_WIDTH);
  const left = Math.max(8, Math.min(trigger.left, window.innerWidth - width - 8));
  const above = trigger.top - 14;
  const below = window.innerHeight - trigger.bottom - 14;
  // The usual side, unless it's short of room and the other has more; past that the menu scrolls
  const [usual, other] = placement === "up" ? [above, below] : [below, above];
  const up = (placement === "up") === (usual >= MENU_HEIGHT || usual >= other);
  return up
    ? { left, width, bottom: window.innerHeight - trigger.top + 6, maxHeight: above }
    : { left, width, top: trigger.bottom + 6, maxHeight: below };
}

export default function NewTripMenu({ placement, trigger, ...actions }: NewTripMenuProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<React.CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const items = menuItems(actions);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }, []);

  const toggle = () => {
    if (open) { close(false); return; }
    if (triggerRef.current) setPosition(menuPosition(triggerRef.current.getBoundingClientRect(), placement));
    setOpen(true);
  };

  useMenuDismissal(open, menuRef, triggerRef, close);

  // Focus the first choice that can be used when the menu opens.
  useEffect(() => {
    if (!open) return;
    const first = menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not([disabled])");
    first?.focus();
  }, [open]);

  const choose = (item: MenuItem) => {
    if (item.disabled) return;
    close(false);
    item.run();
  };

  return (
    <>
      {trigger({ ref: triggerRef, onClick: toggle, "aria-haspopup": "menu", "aria-expanded": open })}
      <AnimatePresence>
        {open && (
          <motion.div
            ref={menuRef}
            role="menu"
            aria-label="New trip"
            onKeyDown={(e) => moveFocus(e, menuRef.current)}
            className="fixed z-[100] rounded-xl shadow-2xl overflow-x-hidden overflow-y-auto border"
            style={{ ...position, backgroundColor: "var(--color-bg-card)", borderColor: "var(--color-border-default)" }}
            initial={{ opacity: 0, y: placement === "up" ? 6 : -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: placement === "up" ? 6 : -6 }}
            transition={{ duration: 0.12 }}
          >
            {items.filter((i) => i.id === "quick").map((item) => <MenuRow key={item.id} item={item} onChoose={choose} />)}
            <div role="group" aria-label="For a day you choose" className="border-y py-1" style={{ borderColor: "var(--color-border-subtle)" }}>
              <p aria-hidden className="px-4 pt-1 text-xs" style={{ color: "var(--color-text-muted)" }}>For a day you choose</p>
              {items.filter((i) => i.small).map((item) => <MenuRow key={item.id} item={item} onChoose={choose} />)}
            </div>
            {items.filter((i) => !i.small && i.id !== "quick").map((item) => <MenuRow key={item.id} item={item} onChoose={choose} />)}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function MenuRow({ item, onChoose }: { item: MenuItem; onChoose: (item: MenuItem) => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={item.disabled}
      onClick={() => onChoose(item)}
      className={`w-full flex items-start gap-3 px-4 ${item.small ? "py-1.5" : "py-3"} text-left cursor-pointer transition-colors
                 hover:bg-[var(--color-surface-hover)] focus-visible:bg-[var(--color-surface-hover)] focus:outline-none
                 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent`}
      title={item.small ? item.detail : undefined}
    >
      <span aria-hidden className={item.small ? "text-base leading-5" : "text-lg leading-6"}>{item.icon}</span>
      <span className="flex flex-col">
        <span className={`text-sm ${item.small ? "font-medium" : "font-semibold"}`} style={{ color: "var(--color-text-primary)" }}>{item.label}</span>
        {!item.small && <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>{item.detail}</span>}
      </span>
    </button>
  );
}

// ==================== KEYBOARD AND DISMISSAL ====================

/** Arrow keys, Home and End move between the menu's usable choices. */
function moveFocus(e: React.KeyboardEvent, menu: HTMLElement | null) {
  if (!menu || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const choices = [...menu.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not([disabled])")];
  if (!choices.length) return;
  const at = choices.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    e.key === "Home" ? 0
    : e.key === "End" ? choices.length - 1
    : e.key === "ArrowDown" ? (at + 1) % choices.length
    : (at - 1 + choices.length) % choices.length;
  choices[next].focus();
}

/** Closes the menu on Escape (back to the button), Tab, a click elsewhere, or scrolling/resizing. */
function useMenuDismissal(
  open: boolean,
  menuRef: React.RefObject<HTMLDivElement | null>,
  triggerRef: React.RefObject<HTMLButtonElement | null>,
  close: (refocus: boolean) => void,
) {
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(true);
      else if (e.key === "Tab") close(false);
    };
    const onMove = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      close(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, menuRef, triggerRef, close]);
}
