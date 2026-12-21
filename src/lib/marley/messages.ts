// What Sanya says when a Marley card runs. Fixed templates: nothing negotiates, approves or
// promises anything. Every body still passes the companion's output check (guard.ts) before
// it is sent; a body that trips it is not sent.
import { PULSE_OPTIONS } from "../engine/default-campaign";
import { checkReply } from "../ai/guard";
import type { SuggestionKind } from "./kinds";

export type MessageContext = {
  firstName: string;
  companionName: string;
  orgName: string;
  recruiterName: string | null;
  portalLink: string;
  joiningDateText: string;
  openItems: string[];
};

export function messageFor(kind: SuggestionKind, c: MessageContext): { subject: string; body: string } | null {
  switch (kind) {
    case "doc_reminder":
      return {
        subject: "A few things still to complete",
        body: [
          `Hi ${c.firstName}, it's ${c.companionName} from ${c.orgName}. A quick reminder: these are still open before you join:`,
          ...c.openItems.map((t) => `• ${t}`),
          `You can complete them on your joining page: ${c.portalLink}. Please don't send documents in this chat.`,
        ].join("\n"),
      };
    case "checkin_followup":
      return {
        subject: "Checking in",
        body: `Hi ${c.firstName}, it's ${c.companionName}. Just checking in: how are things going ahead of your start? If anything's on your mind, reply here or ask for ${c.recruiterName ?? "your recruiter"} and I'll pass it on.`,
      };
    case "date_confirm_reminder":
      return {
        subject: "Can you confirm your joining date?",
        body: `Hi ${c.firstName}, could you confirm you're still on track to join on ${c.joiningDateText}? Just reply with a number:\n\n${PULSE_OPTIONS.join("\n")}`,
      };
    case "concern_followup":
      return {
        subject: "We've seen your message",
        body: `Hi ${c.firstName}, thanks for letting us know. ${c.recruiterName ?? "Your recruiter"} has seen your message and will get in touch with you personally.`,
      };
    default:
      return null; // date changes use the existing confirmation; corrections are the recruiter's own words
  }
}

/** True when a body passes the companion's output check (no pay, terms, approvals, promises or pressure). */
export function passesOutputCheck(body: string) {
  return checkReply(body).length === 0;
}
