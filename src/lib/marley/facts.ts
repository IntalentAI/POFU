// Card facts: a small snapshot taken when Marley raises a card, so the card's reason is
// built from facts in fixed wording (never from model text) and reads the same whenever
// it is opened. Pure: no I/O.
import { CONCERN_CATEGORIES, type ConcernCategory } from "../constants";
import { daysBetween, fmtDate, startOfDayUTC } from "../dates";
import type { SuggestionKind } from "./kinds";

export const CARD_FACTS_VERSION = 1;

/** What Marley reads about one joiner when deciding what to suggest. */
export type CandidateSnapshot = {
  id: string;
  orgId: string;
  firstName: string;
  recruiterId: string | null;
  recruiterName: string | null;
  status: string;
  joiningDate: Date;
  offerAcceptedAt: Date;
  lastConfirmedAt: Date | null;
  lastInboundAt: Date | null;
  optedOut: boolean;
  engagementPaused: boolean;
  arrivalReportedAt: Date | null;
  hasContact: boolean;
  companionName: string;
  checklist: { id: string; title: string; status: string; required: boolean; allowUpload: boolean; category: string; dueDate: Date | null }[];
  concerns: { id: string; category: string; severity: string; createdAt: Date; requestedDate: Date | null }[];
  /** Check-ins (journey messages and pulses, not the welcome) already sent, newest first. */
  sentCheckins: { sentAt: Date }[];
  /** The candidate's latest message, if any. */
  lastInboundText: string | null;
};

export type CardFacts = {
  version: typeof CARD_FACTS_VERSION;
  capturedAt: string;
  kind: SuggestionKind;
  firstName: string;
  companionName: string;
  recruiterName: string | null;
  daysToJoin: number;
  joiningWeekday: string;
  /** Titles of open items (at most 3, screened), and how many in all. */
  openItems: string[];
  openItemCount: number;
  overdueItemCount: number;
  unansweredCheckins: number;
  hoursSinceCandidateWrote: number | null;
  confirmed: boolean;
  concern: { id: string; category: string; label: string; severity: string; hoursOpen: number } | null;
  /** For a date-change request: the requested and current joining dates, written out. */
  requestedDate: string | null;
  currentDate: string | null;
  /** The candidate's latest words as a short marked quote (≤ 80 characters, screened), or null. */
  candidateQuote: string | null;
};

// --- wording rules -------------------------------------------------------------------

const PAY_RE =
  /\b(salary|salaries|pay|paid|payment|wage|wages|ctc|compensation|remuneration|package|stipend|bonus|lpa|lakhs?|crores?|per annum|hike|increment|equity|esops?|negotiat\w*)\b|[$₹€£¥]|\b\d+(?:\.\d+)?\s?k\b/i;
const OUTCOME_RE =
  /\b(hired|rejected|rejection|selected|shortlisted|rescind\w*|withdrawn|fired|terminated|offer letter|job offer|counter ?offer|accepted the offer|declined the offer)\b/i;
const CONTACT_RE = /(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+|\+?\d[\d\s-]{7,}\d/i;

/** True when free text (an item title, a name, a candidate's words) may go on a card. */
export function isSafeCardText(text: string): boolean {
  return !PAY_RE.test(text) && !OUTCOME_RE.test(text) && !CONTACT_RE.test(text);
}

const QUOTE_MAX = 80;

/** The candidate's words as a card may show them: one line, ≤ 80 characters, screened; otherwise null. */
export function clipQuote(text: string | null | undefined): string | null {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  if (!line || !isSafeCardText(line)) return null;
  const clipped = line.length <= QUOTE_MAX ? line : `${line.slice(0, QUOTE_MAX - 1).trimEnd()}…`;
  return clipped.replace(/"/g, "'");
}

const safeName = (n: string) => {
  const s = n.trim().slice(0, 40);
  return s && isSafeCardText(s) ? s : "the joiner";
};

const hoursBetween = (later: Date, earlier: Date) => Math.max(0, Math.round((later.getTime() - earlier.getTime()) / 3600_000));

export const isOpenItem = (i: { status: string; required: boolean; allowUpload: boolean; category: string }) =>
  i.required && (i.status === "pending" || i.status === "rejected") && (i.allowUpload || i.category !== "background");

/** Check-ins sent at least two days ago that the candidate hasn't answered since. */
export function unansweredCheckins(s: Pick<CandidateSnapshot, "sentCheckins" | "lastInboundAt">, now: Date) {
  const last = s.lastInboundAt?.getTime() ?? 0;
  return s.sentCheckins.filter((c) => c.sentAt.getTime() > last && daysBetween(c.sentAt, now) >= 2).length;
}

export function buildFacts(kind: SuggestionKind, s: CandidateSnapshot, now: Date, concernId?: string): CardFacts {
  const open = s.checklist.filter(isOpenItem);
  const concern = concernId ? s.concerns.find((k) => k.id === concernId) ?? null : null;
  const today = startOfDayUTC(now);
  return {
    version: CARD_FACTS_VERSION,
    capturedAt: now.toISOString(),
    kind,
    firstName: safeName(s.firstName),
    companionName: safeName(s.companionName),
    recruiterName: s.recruiterName && isSafeCardText(s.recruiterName) ? s.recruiterName.slice(0, 60) : null,
    daysToJoin: daysBetween(now, s.joiningDate),
    joiningWeekday: s.joiningDate.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }),
    openItems: open.map((i) => i.title.trim().slice(0, 60)).filter(isSafeCardText).slice(0, 3),
    openItemCount: open.length,
    overdueItemCount: open.filter((i) => i.dueDate && i.dueDate < today).length,
    unansweredCheckins: unansweredCheckins(s, now),
    hoursSinceCandidateWrote: s.lastInboundAt ? hoursBetween(now, s.lastInboundAt) : null,
    confirmed: Boolean(s.lastConfirmedAt),
    concern: concern
      ? { id: concern.id, category: concern.category, label: CONCERN_CATEGORIES[concern.category as ConcernCategory]?.label ?? "A concern", severity: concern.severity, hoursOpen: hoursBetween(now, concern.createdAt) }
      : null,
    requestedDate: concern?.requestedDate ? fmtDate(concern.requestedDate, { weekday: "long", month: "short", day: "numeric", year: undefined }) : null,
    currentDate: fmtDate(s.joiningDate, { weekday: "long", month: "short", day: "numeric", year: undefined }),
    candidateQuote: kind === "concern_followup" || kind === "date_change_review" || kind === "confirm_arrival" ? clipQuote(s.lastInboundText) : null,
  };
}

export function parseFacts(json: unknown): CardFacts | null {
  try {
    const v = typeof json === "string" ? JSON.parse(json) : json;
    return v && typeof v === "object" && (v as CardFacts).version === CARD_FACTS_VERSION ? (v as CardFacts) : null;
  } catch {
    return null;
  }
}
