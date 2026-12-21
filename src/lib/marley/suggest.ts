// What Marley would raise for one joiner right now. Pure: a snapshot in, proposals out.
// The service (service.ts) stores them as cards, without repeating one already decided.
import { buildFacts, isOpenItem, unansweredCheckins, type CandidateSnapshot, type CardFacts } from "./facts";
import { SUGGESTION_KINDS, type SuggestionKind } from "./kinds";
import { classifyUrgency, type Urgency, type UrgencyReason } from "./urgency";
import { daysBetween, startOfDayUTC } from "../dates";

export type Proposal = {
  kind: SuggestionKind;
  candidateId: string;
  recruiterId: string | null;
  /** Same key = same card: an open card is refreshed, a decided one is never raised again. */
  dedupeKey: string;
  facts: CardFacts;
  params: Record<string, unknown>;
  urgency: Urgency;
  urgencyReason: UrgencyReason;
};

/** Don't raise the same kind of reminder for a joiner again within this many days. */
export const KIND_COOLDOWN_DAYS: Partial<Record<SuggestionKind, number>> = { doc_reminder: 3, checkin_followup: 4, date_confirm_reminder: 3 };

export function proposeFor(s: CandidateSnapshot, now: Date): Proposal[] {
  if (s.status !== "pre_joining") return [];
  const out: Proposal[] = [];
  const daysToJoin = daysBetween(now, s.joiningDate);
  const canMessage = s.hasContact && !s.optedOut;
  const push = (kind: SuggestionKind, dedupeKey: string, params: Record<string, unknown> = {}, concernId?: string) => {
    if (SUGGESTION_KINDS[kind].candidateFacing && kind !== "date_change_review" && !canMessage) return;
    const facts = buildFacts(kind, s, now, concernId);
    const { urgency, reason } = classifyUrgency(kind, facts);
    out.push({ kind, candidateId: s.id, recruiterId: s.recruiterId, dedupeKey, facts, params, urgency, urgencyReason: reason });
  };

  if (s.arrivalReportedAt) push("confirm_arrival", `arrival:${s.id}:${s.arrivalReportedAt.toISOString().slice(0, 10)}`);

  const dateChange = s.concerns.find((k) => k.category === "joining_date_change");
  if (dateChange?.requestedDate) {
    push("date_change_review", `datechange:${dateChange.id}:${dateChange.requestedDate.toISOString().slice(0, 10)}`, { concernId: dateChange.id, requestedDate: dateChange.requestedDate.toISOString() }, dateChange.id);
  }
  for (const k of s.concerns) {
    if (k === dateChange && dateChange.requestedDate) continue;
    push("concern_followup", `concern:${k.id}`, { concernId: k.id }, k.id);
  }

  // Reminders are Sanya's journey work: not while the recruiter has paused engagement.
  if (!s.engagementPaused && daysToJoin >= 0) {
    const open = s.checklist.filter(isOpenItem);
    const overdue = open.some((i) => i.dueDate && i.dueDate < startOfDayUTC(now));
    if (open.length && (daysToJoin <= 14 || overdue)) {
      push("doc_reminder", `docs:${s.id}:${open.map((i) => i.id).sort().join(",")}`, { itemIds: open.map((i) => i.id) });
    }
    if (unansweredCheckins(s, now) >= 2) push("checkin_followup", `checkin:${s.id}:${s.sentCheckins[0]?.sentAt.toISOString() ?? ""}`);
    if (!s.lastConfirmedAt && daysToJoin <= 10 && !dateChange) {
      push("date_confirm_reminder", `dateconfirm:${s.id}:${s.joiningDate.toISOString().slice(0, 10)}`);
    }
  }
  return out;
}
