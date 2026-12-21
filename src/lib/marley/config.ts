// Marley: the recruiter-facing assistant in Joining Assurance. Everything is off unless
// MARLEY_ENABLED is on; each piece below has its own flag on top of that, also off by default.
import { flag } from "../flags";

type Env = Record<string, string | undefined>;
const env = (): Env => process.env as Env;

export const MARLEY_FLAGS = {
  /** Master switch: suggestion cards, the Marley feed page and the nav item. */
  MARLEY_ENABLED: "MARLEY_ENABLED",
  /** Offer to do an eligible kind of step on its own after a run of yeses. */
  MARLEY_TRUST_DIAL: "MARLEY_TRUST_DIAL",
  /** Hold low-urgency cards for one morning card per recruiter; urgent ones interrupt. */
  MARLEY_MORNING_DIGEST: "MARLEY_MORNING_DIGEST",
  /** Hold window for candidate-facing sends, undo, and the plain-words action log. */
  MARLEY_UNDO: "MARLEY_UNDO",
  /** Notice a recruiter's recurring questions and offer to have the answer ready on a schedule. */
  MARLEY_RECURRING_ASKS: "MARLEY_RECURRING_ASKS",
  /** Notice a recruiter's repeated manual messages and offer a personal journey step. */
  MARLEY_AUTOMATE_MANUAL: "MARLEY_AUTOMATE_MANUAL",
} as const;

export type MarleyFeature = "trust" | "digest" | "undo" | "asks" | "automate";
const FEATURE_FLAG: Record<MarleyFeature, string> = {
  trust: MARLEY_FLAGS.MARLEY_TRUST_DIAL,
  digest: MARLEY_FLAGS.MARLEY_MORNING_DIGEST,
  undo: MARLEY_FLAGS.MARLEY_UNDO,
  asks: MARLEY_FLAGS.MARLEY_RECURRING_ASKS,
  automate: MARLEY_FLAGS.MARLEY_AUTOMATE_MANUAL,
};

export function marleyOn(source: Env = env()) {
  return flag(MARLEY_FLAGS.MARLEY_ENABLED, source);
}

/** A Marley feature is on only when Marley itself is on and the feature's own flag is on. */
export function featureOn(feature: MarleyFeature, source: Env = env()) {
  return marleyOn(source) && flag(FEATURE_FLAG[feature], source);
}

function int(source: Env, name: string, fallback: number, min: number, max: number) {
  const raw = source[name];
  const n = Number(raw);
  return raw !== undefined && raw !== "" && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export type TrustConfig = { streakLength: number; windowDays: number; cooldownDays: number };

/** MARLEY_TRUST_STREAK (default 10, never below 3), MARLEY_TRUST_WINDOW_DAYS (30), MARLEY_TRUST_COOLDOWN_DAYS (30). */
export function trustConfig(source: Env = env()): TrustConfig {
  return {
    streakLength: int(source, "MARLEY_TRUST_STREAK", 10, 3, 100),
    windowDays: int(source, "MARLEY_TRUST_WINDOW_DAYS", 30, 1, 365),
    cooldownDays: int(source, "MARLEY_TRUST_COOLDOWN_DAYS", 30, 1, 365),
  };
}

export const MAX_HOLD_SECONDS = 900;

/** Workspace default hold window for candidate-facing sends: MARLEY_HOLD_SECONDS (default 60, 0 = no hold, at most 900). */
export function defaultHoldSeconds(source: Env = env()) {
  return int(source, "MARLEY_HOLD_SECONDS", 60, 0, MAX_HOLD_SECONDS);
}
