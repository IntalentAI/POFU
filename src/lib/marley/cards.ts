// Marley's cards: one per suggestion. The reason ("why") is built from the stored facts in
// fixed wording. Pure: no I/O.
import { parseFacts, type CardFacts } from "./facts";
import { isSuggestionKind, type SuggestionKind } from "./kinds";
import type { Urgency } from "./urgency";

export type MarleyCard = {
  title: string;
  /** Marley's question, e.g. "Want Sanya to remind Ravi?" (null once nothing waits). */
  question: string | null;
  why: string;
  /** What a yes does, who does it. Null when nothing waits for the recruiter. */
  whatHappensOnYes: string | null;
  statusLine: string;
  needsYes: boolean;
  whySource: "facts" | "fixed";
  candidateQuote: { text: string; by: string } | null;
  urgency: Urgency;
};

export type CardInput = {
  kind: string;
  status: string; // open | accepted | declined | done | auto_done | held | undone | expired | withdrawn | failed
  urgency: string;
  facts: unknown;
  params?: unknown;
};

/** How a card describes a concern category: plain words, never the AI's own summary. */
export const CONCERN_WORDING: Record<string, string> = {
  competing_offer: "mentioned another offer",
  counteroffer: "mentioned a counteroffer from their current employer",
  salary: "asked about the offer details",
  joining_date_change: "asked to change the joining date",
  relocation: "asked about relocation or travel",
  manager: "raised something about the manager",
  documentation: "had trouble with a document",
  personal: "mentioned personal circumstances",
  reconsidering: "said they're reconsidering",
  withdrawal: "talked about withdrawing",
  unanswered_question: "asked something Sanya couldn't answer",
  other: "raised something that needs you",
};

export function joinPhrase(f: Pick<CardFacts, "daysToJoin" | "joiningWeekday">) {
  const d = f.daysToJoin;
  if (d < 0) return `was due to join ${-d} day${d === -1 ? "" : "s"} ago`;
  if (d === 0) return "joins today";
  if (d === 1) return `joins tomorrow (${f.joiningWeekday})`;
  if (d <= 6) return `joins on ${f.joiningWeekday} (in ${d} days)`;
  return `joins in ${d} days`;
}

const ago = (h: number) => (h < 1 ? "just now" : h < 24 ? `${h} hour${h === 1 ? "" : "s"} ago` : `${Math.round(h / 24)} day${Math.round(h / 24) === 1 ? "" : "s"} ago`);

const list = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

function itemsPhrase(f: CardFacts) {
  const n = f.openItemCount;
  if (f.openItems.length && f.openItems.length === n) return list(f.openItems);
  if (f.openItems.length) return `${list(f.openItems)} (${n} in all)`;
  return `${n} item${n === 1 ? "" : "s"}`;
}

function whyFromFacts(kind: SuggestionKind, f: CardFacts) {
  const name = f.firstName;
  switch (kind) {
    case "doc_reminder": {
      const overdue = f.overdueItemCount ? ` ${f.overdueItemCount === f.openItemCount ? "All are" : `${f.overdueItemCount} ${f.overdueItemCount === 1 ? "is" : "are"}`} past due.` : "";
      return `${name} hasn't completed ${itemsPhrase(f)} and ${joinPhrase(f)}.${overdue}`;
    }
    case "checkin_followup": {
      const wrote = f.hoursSinceCandidateWrote === null ? "hasn't written yet" : `last wrote ${ago(f.hoursSinceCandidateWrote)}`;
      return `${name} hasn't replied to the last ${f.unansweredCheckins} check-ins and ${wrote}. ${cap(joinPhrase(f))}.`;
    }
    case "date_confirm_reminder":
      return `${name} hasn't confirmed the joining date and ${joinPhrase(f)}.`;
    case "concern_followup": {
      const k = f.concern;
      const what = CONCERN_WORDING[k?.category ?? "other"] ?? CONCERN_WORDING.other;
      const pri = k?.severity === "high" ? " It's high priority." : "";
      return `${name} ${what} ${k ? ago(k.hoursOpen) : "recently"} and ${joinPhrase(f)}.${pri}`;
    }
    case "confirm_arrival":
      return `${name} told Sanya they've arrived for their first day.`;
    case "date_change_review":
      return f.requestedDate
        ? `${name} asked to move the joining date from ${f.currentDate} to ${f.requestedDate}.`
        : `${name} asked to change the joining date (now ${f.currentDate}) but didn't give a new one.`;
    case "correction":
      return `You asked to undo a message that had already reached ${name}.`;
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function titleOf(kind: SuggestionKind, name: string, waiting: boolean, f: CardFacts | null) {
  const n = f?.openItemCount ?? 0;
  const items = `${n || ""} item${n === 1 ? "" : "s"}`.trim();
  const t: Record<SuggestionKind, [string, string]> = {
    doc_reminder: [`Remind ${name} about ${items}`, `Reminded ${name} about ${items}`],
    checkin_followup: [`Check in with ${name}`, `Checked in with ${name}`],
    date_confirm_reminder: [`Ask ${name} to confirm the joining date`, `Asked ${name} to confirm the joining date`],
    concern_followup: [`Let ${name} know you'll be in touch`, `Told ${name} you'll be in touch`],
    confirm_arrival: [`Confirm ${name} has joined`, `Confirmed ${name} has joined`],
    date_change_review: [`Review ${name}'s joining-date request`, `Moved ${name}'s joining date`],
    correction: [`Send ${name} a correction`, `Sent ${name} a correction`],
  };
  return t[kind][waiting ? 0 : 1];
}

function questionOf(kind: SuggestionKind, f: CardFacts) {
  const name = f.firstName, sanya = f.companionName;
  switch (kind) {
    case "doc_reminder": return `Want ${sanya} to remind ${name}?`;
    case "checkin_followup": return `Want ${sanya} to send ${name} a short check-in?`;
    case "date_confirm_reminder": return `Want ${sanya} to ask ${name} to confirm?`;
    case "concern_followup": return `Want ${sanya} to tell ${name} you've seen it and will be in touch?`;
    case "confirm_arrival": return `Mark ${name} as joined?`;
    case "date_change_review": return f.requestedDate ? `Approve the new date?` : null;
    case "correction": return `Want to send ${name} a correction?`;
  }
}

function yesLine(kind: SuggestionKind, f: CardFacts) {
  const name = f.firstName, sanya = f.companionName;
  switch (kind) {
    case "doc_reminder": return `${sanya} sends ${name} a reminder listing what's still open, with the joining-page link.`;
    case "checkin_followup": return `${sanya} sends ${name} a short, friendly check-in.`;
    case "date_confirm_reminder": return `${sanya} asks ${name} to confirm the joining date with one tap.`;
    case "concern_followup": return `${sanya} tells ${name} you've seen it and will get in touch personally. Nothing about pay, dates or terms is said; the conversation is yours.`;
    case "confirm_arrival": return `${name} is marked joined and the journey stops.`;
    case "date_change_review": return f.requestedDate ? `The joining date moves to ${f.requestedDate}, the journey is rebuilt and ${sanya} tells ${name} it's confirmed.` : null;
    case "correction": return `Your correction goes to ${name} from you.`;
  }
}

const STATUS_LINE: Record<string, string> = {
  open: "Waiting for your yes",
  accepted: "You said yes",
  held: "Sending shortly. You can still undo it",
  done: "Done",
  auto_done: "Done on its own (you switched this on)",
  declined: "You said no",
  undone: "Undone",
  expired: "No longer needed",
  withdrawn: "No longer needed",
  failed: "Couldn't be done",
  blocked: "Stopped before sending",
};

export function renderCard(input: CardInput): MarleyCard {
  const f = parseFacts(input.facts);
  const kind: SuggestionKind = isSuggestionKind(input.kind) ? input.kind : "correction";
  const waiting = input.status === "open";
  const name = f?.firstName ?? "the joiner";
  const urgency = (input.urgency === "urgent" ? "urgent" : "normal") as Urgency;
  if (!f) {
    return {
      title: titleOf(kind, name, waiting, null), question: null, why: "Open the joiner's page to see what Marley noticed.", whatHappensOnYes: null,
      statusLine: STATUS_LINE[input.status] ?? input.status, needsYes: false, whySource: "fixed", candidateQuote: null, urgency,
    };
  }
  return {
    title: titleOf(kind, name, waiting, f),
    question: waiting ? questionOf(kind, f) : null,
    why: whyFromFacts(kind, f),
    whatHappensOnYes: waiting ? yesLine(kind, f) : null,
    statusLine: STATUS_LINE[input.status] ?? input.status,
    needsYes: waiting && questionOf(kind, f) !== null,
    whySource: "facts",
    candidateQuote: f.candidateQuote ? { text: f.candidateQuote, by: name } : null,
    urgency,
  };
}
