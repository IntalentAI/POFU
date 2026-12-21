// The kinds of step Marley can suggest. Each card is one of these. This registry is the
// enforcement for what may ever become automatic (trust dial) and what always needs the
// recruiter's yes: offers, money and terms, outcomes and arrival confirmation never move.

export type SuggestionKind =
  | "doc_reminder"
  | "checkin_followup"
  | "date_confirm_reminder"
  | "concern_followup"
  | "confirm_arrival"
  | "date_change_review"
  | "correction";

type KindDef = {
  /** Sanya messages the candidate when this runs. */
  candidateFacing: boolean;
  /** May the trust dial ever offer to do it without asking? */
  trustEligible: boolean;
  /** Plural label used in plain-words sentences. */
  label: string;
  /** "I'll … on my own" */
  verb: string;
};

export const SUGGESTION_KINDS: Record<SuggestionKind, KindDef> = {
  doc_reminder: { candidateFacing: true, trustEligible: true, label: "document reminders", verb: "remind joiners about documents and items still to complete" },
  checkin_followup: { candidateFacing: true, trustEligible: true, label: "check-in follow-ups", verb: "follow up when a joiner hasn't answered the last check-ins" },
  date_confirm_reminder: { candidateFacing: true, trustEligible: true, label: "joining-date confirmation reminders", verb: "ask joiners to confirm their joining date" },
  concern_followup: { candidateFacing: true, trustEligible: false, label: "replies to candidate concerns", verb: "" },
  confirm_arrival: { candidateFacing: false, trustEligible: false, label: "arrival confirmations", verb: "" },
  date_change_review: { candidateFacing: true, trustEligible: false, label: "joining-date changes", verb: "" },
  correction: { candidateFacing: true, trustEligible: false, label: "corrections", verb: "" },
};

/** Never automatic, whatever the streak or a preference says: outcomes, terms, concerns, arrival, corrections. */
export const ALWAYS_NEEDS_RECRUITER: ReadonlySet<string> = new Set(["concern_followup", "confirm_arrival", "date_change_review", "correction"]);

/** A kind whose name is about money, offers or outcomes is never eligible, even if someone adds it to the list. */
const MONEY_OR_OUTCOME_RE = /(^|_)(offer|salary|pay|payment|compensation|ctc|reject|rescind|withdraw|drop|joined|hire|arrival|terms|date_change)(_|$)/;

export const isSuggestionKind = (k: string): k is SuggestionKind => Object.prototype.hasOwnProperty.call(SUGGESTION_KINDS, k);

export type TrustKind = "doc_reminder" | "checkin_followup" | "date_confirm_reminder";

/** True only for an allow-listed, low-risk reminder kind. Checked on every trust path. */
export function isTrustEligible(kind: string): kind is TrustKind {
  if (!isSuggestionKind(kind)) return false;
  if (ALWAYS_NEEDS_RECRUITER.has(kind) || MONEY_OR_OUTCOME_RE.test(kind)) return false;
  return SUGGESTION_KINDS[kind].trustEligible;
}

export const TRUST_KINDS = (Object.keys(SUGGESTION_KINDS) as SuggestionKind[]).filter(isTrustEligible) as TrustKind[];
