// ==================== START-UP SYNC PROFILE ====================
// Where start-up sync's time goes: each step's duration, and how many
// records were decrypted and encrypted (each encrypt is one upload), logged
// once as a summary when start-up sync finishes ("[wish-sync] start-up …"),
// and again 10 s later to include the live listeners' first snapshots.
// With localStorage "syncProfile" = "1" it also counts console messages by
// their [prefix], to find chatty logging. No effect on what syncs.

type Counter = "decrypt" | "encrypt";

let t0 = 0;
let last = 0;
let steps: string[] = [];
let counts: Record<Counter, number> = { decrypt: 0, encrypt: 0 };
let logCounts: Map<string, number> | null = null;
let restoreLog: (() => void) | null = null;

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function countLogs(): void {
  try {
    if (localStorage.getItem("syncProfile") !== "1" || restoreLog) return;
  } catch { return; }
  logCounts = new Map();
  const original = console.log;
  console.log = (...args: unknown[]) => {
    const prefix = typeof args[0] === "string" ? (/^\[[^\]]+\][^:—\d]*/.exec(args[0])?.[0] ?? "(other)").trim() : "(other)";
    logCounts!.set(prefix, (logCounts!.get(prefix) ?? 0) + 1);
    original(...args);
  };
  restoreLog = () => { console.log = original; restoreLog = null; };
}

/** Starts a profile for one start-up run. */
export function profileStart(): void {
  t0 = last = performance.now();
  steps = [];
  counts = { decrypt: 0, encrypt: 0 };
  countLogs();
}

/** Marks the end of a step. */
export function profileStep(name: string): void {
  if (!t0) return;
  const now = performance.now();
  steps.push(`${name} ${secs(now - last)}`);
  last = now;
}

export function profileCount(kind: Counter, n = 1): void {
  counts[kind] += n;
}

function summary(label: string): string {
  const logs = logCounts ? ` · logs: ${[...logCounts].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} ${n}`).join(", ")}` : "";
  return `[wish-sync] start-up ${label} ${secs(performance.now() - t0)}: ${steps.join(", ")} · ${counts.decrypt} decrypted, ${counts.encrypt} uploaded${logs}`;
}

/** Logs the summary now, and once more after the listeners' first snapshots. */
export function profileDone(): void {
  if (!t0) return;
  console.info(summary("took"));
  setTimeout(() => {
    console.info(summary("plus listeners, after"));
    restoreLog?.();
    t0 = 0;
  }, 10_000);
}
