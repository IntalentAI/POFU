// Which cards interrupt and which wait for the morning card. Pure.
import type { CardFacts } from "./facts";
import type { SuggestionKind } from "./kinds";

export type Urgency = "urgent" | "normal";
export type UrgencyReason = "high_concern" | "wavering" | "joining_soon_blocked" | null;

/** Concern categories that mean the candidate may not join: these always interrupt. */
export const WAVERING_CATEGORIES: ReadonlySet<string> = new Set(["reconsidering", "withdrawal", "competing_offer", "counteroffer"]);

const BLOCKER_KINDS: ReadonlySet<SuggestionKind> = new Set(["doc_reminder", "date_confirm_reminder", "checkin_followup", "concern_followup", "date_change_review"]);

/**
 * Urgent (interrupts the recruiter now): a high-priority concern, a candidate wavering, or
 * joining in two days or less with something still blocking (open items or no confirmation).
 * Everything else is normal and waits for the morning card when batching is on.
 */
export function classifyUrgency(kind: SuggestionKind, f: Pick<CardFacts, "concern" | "daysToJoin" | "openItemCount" | "confirmed">): { urgency: Urgency; reason: UrgencyReason } {
  if (f.concern && WAVERING_CATEGORIES.has(f.concern.category)) return { urgency: "urgent", reason: "wavering" };
  if (f.concern?.severity === "high") return { urgency: "urgent", reason: "high_concern" };
  if (BLOCKER_KINDS.has(kind) && f.daysToJoin >= 0 && f.daysToJoin <= 2 && (f.openItemCount > 0 || !f.confirmed)) {
    return { urgency: "urgent", reason: "joining_soon_blocked" };
  }
  return { urgency: "normal", reason: null };
}

/** Feed order: urgent first, then cards waiting for a yes, then the soonest joiner, then newest. */
export function compareCards(
  a: { urgency: string; status: string; daysToJoin: number; createdAt: Date },
  b: { urgency: string; status: string; daysToJoin: number; createdAt: Date },
) {
  const u = (x: string) => (x === "urgent" ? 0 : 1);
  const w = (x: string) => (x === "open" ? 0 : 1);
  return u(a.urgency) - u(b.urgency) || w(a.status) - w(b.status) || a.daysToJoin - b.daysToJoin || b.createdAt.getTime() - a.createdAt.getTime();
}
