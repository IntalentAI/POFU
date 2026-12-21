// The database Marley uses. Every function takes it as a parameter so the logic can be
// tested with an in-memory stand-in; the app passes the real Prisma client (`db`).
// Only flat where-clauses are used on Marley's own tables (no includes), which keeps
// the stand-in small. JSON columns are stored as strings (SQLite/D1).
import type { PrismaClient } from "@prisma/client";

export type MarleyDb = Pick<
  PrismaClient,
  | "marleySuggestion"
  | "marleyHeldSend"
  | "marleyActivity"
  | "marleyPreference"
  | "marleyTrustOffer"
  | "marleyDigest"
  | "marleyAsk"
  | "marleyStandingRequest"
  | "marleyAutomationOffer"
>;

export const json = (v: unknown) => JSON.stringify(v ?? null);

export function parseJson<T>(s: unknown, fallback: T): T {
  if (typeof s !== "string") return (s as T) ?? fallback;
  try {
    return (JSON.parse(s) as T) ?? fallback;
  } catch {
    return fallback;
  }
}
