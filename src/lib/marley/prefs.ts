// Marley's preferences. Every one can be set by telling Marley (see tools.ts); each change is
// logged in plain words and can be undone. A recruiter's own value wins over the workspace
// value (userId ""), which wins over the default.
import { logActivity } from "./activity";
import { defaultHoldSeconds, MAX_HOLD_SECONDS } from "./config";
import { isTrustEligible } from "./kinds";
import type { MarleyDb } from "./store";
import { json, parseJson } from "./store";

export type PrefValues = {
  /** Local time of the morning card, "HH:MM" on a quarter hour. */
  digest_time: string;
  /** false: every card reaches the recruiter at once, as without the morning card. */
  batch_low_urgency: boolean;
  /** IANA time zone; null uses the workspace's. */
  timezone: string | null;
  /** Hold window for candidate-facing sends, seconds (0 = no hold). */
  hold_seconds: number;
  /** Kinds Marley does on its own (trust dial). Only eligible kinds are ever kept. */
  auto_kinds: string[];
  /** Notice recurring questions and offer to have them ready. */
  ask_suggestions: boolean;
  /** Offer to automate repeated manual work. */
  automation_offers: boolean;
  automation_min_occurrences: number;
  automation_window_days: number;
};

export type PrefKey = keyof PrefValues;

export const PREF_DEFAULTS = (): PrefValues => ({
  digest_time: "09:00",
  batch_low_urgency: true,
  timezone: null,
  hold_seconds: defaultHoldSeconds(),
  auto_kinds: [],
  ask_suggestions: true,
  automation_offers: true,
  automation_min_occurrences: 5,
  automation_window_days: 14,
});

export function isValidTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Validate and normalise a value; null when it isn't allowed. */
export function normalisePref<K extends PrefKey>(key: K, value: unknown): PrefValues[K] | null {
  const out = (v: unknown) => v as PrefValues[K];
  switch (key) {
    case "digest_time": {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
      if (!m) return null;
      const h = Number(m[1]), min = Number(m[2]);
      if (h > 23 || min > 59) return null;
      const q = Math.round(min / 15) * 15;
      const [hh, mm] = q === 60 ? [(h + 1) % 24, 0] : [h, q];
      return out(`${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`);
    }
    case "batch_low_urgency":
    case "ask_suggestions":
    case "automation_offers":
      return typeof value === "boolean" ? out(value) : null;
    case "timezone":
      return value === null ? out(null) : typeof value === "string" && isValidTimeZone(value) ? out(value) : null;
    case "hold_seconds": {
      const n = Number(value);
      return Number.isInteger(n) && n >= 0 && n <= MAX_HOLD_SECONDS ? out(n) : null;
    }
    case "auto_kinds":
      return Array.isArray(value) ? out([...new Set(value.map(String).filter(isTrustEligible))].sort()) : null;
    case "automation_min_occurrences": {
      const n = Number(value);
      return Number.isInteger(n) && n >= 3 && n <= 50 ? out(n) : null;
    }
    case "automation_window_days": {
      const n = Number(value);
      return Number.isInteger(n) && n >= 7 && n <= 30 ? out(n) : null;
    }
  }
  return null;
}

export async function getPrefs(db: MarleyDb, orgId: string, userId: string | null): Promise<PrefValues> {
  const rows = await db.marleyPreference.findMany({ where: { orgId, userId: { in: userId ? ["", userId] : [""] } } });
  const out = PREF_DEFAULTS();
  // Workspace rows first, then the recruiter's own.
  for (const r of [...rows].sort((a: { userId: string }, b: { userId: string }) => (a.userId === "" ? -1 : 0) - (b.userId === "" ? -1 : 0))) {
    const key = r.key as PrefKey;
    if (!(key in out)) continue;
    const v = normalisePref(key, parseJson(r.value, null));
    if (v !== null || key === "timezone") (out as Record<string, unknown>)[key] = v;
  }
  return out;
}

export type PrefChange<K extends PrefKey = PrefKey> = { ok: true; key: K; before: PrefValues[K]; after: PrefValues[K]; activityId: string } | { ok: false; error: string };

/**
 * Set one preference for a recruiter (or the workspace with userId ""), log it in plain
 * words with before/after, and make it undoable. `sentence` is what Marley says back.
 */
export async function setPref<K extends PrefKey>(
  db: MarleyDb,
  p: { orgId: string; userId: string; actorUserId: string; key: K; value: unknown; sentence: string; now?: Date },
): Promise<PrefChange<K>> {
  const value = normalisePref(p.key, p.value);
  if (value === null && p.key !== "timezone") return { ok: false, error: `That isn't a valid value for ${p.key}.` };
  const before = (await getPrefs(db, p.orgId, p.userId || null))[p.key];
  const existing = await db.marleyPreference.findFirst({ where: { orgId: p.orgId, userId: p.userId, key: p.key } });
  if (existing) await db.marleyPreference.update({ where: { id: existing.id }, data: { value: json(value), updatedAt: p.now ?? new Date() } });
  else await db.marleyPreference.create({ data: { orgId: p.orgId, userId: p.userId, key: p.key, value: json(value), updatedAt: p.now ?? new Date() } });
  const a = await logActivity(db, {
    orgId: p.orgId, userId: p.actorUserId, kind: "preference_changed", text: p.sentence,
    detail: { key: p.key, scope: p.userId ? "recruiter" : "workspace", forUserId: p.userId, before, after: value },
    undoKind: "revert_pref", now: p.now,
  });
  return { ok: true, key: p.key, before, after: value as PrefValues[K], activityId: a.id };
}

/** Put a preference back to `before`, only if it still has the value this change set. */
export async function revertPref(db: MarleyDb, p: { orgId: string; forUserId: string; key: PrefKey; before: unknown; after: unknown; actorUserId: string; now?: Date }) {
  const current = (await getPrefs(db, p.orgId, p.forUserId || null))[p.key];
  if (JSON.stringify(current) !== JSON.stringify(p.after)) return { ok: false as const, reason: "changed_since" as const };
  const existing = await db.marleyPreference.findFirst({ where: { orgId: p.orgId, userId: p.forUserId, key: p.key } });
  if (existing) await db.marleyPreference.update({ where: { id: existing.id }, data: { value: json(p.before), updatedAt: p.now ?? new Date() } });
  return { ok: true as const };
}
