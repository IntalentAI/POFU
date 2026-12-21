// Marley's plain-words action log. Every step Marley or Sanya takes for a recruiter, every
// yes/no, undo and preference change is one row with a sentence a person can read.
// Recipients are always masked.
import type { MarleyDb } from "./store";
import { json } from "./store";

export type UndoKind =
  | "cancel_held" // a held send: cancel before it goes
  | "reopen_card" // a "no" on a card: put it back
  | "revert_pref" // a preference change: put the old value back (if nobody changed it since)
  | "switch_off_auto" // a kind switched to automatic: switch it back off
  | "stop_standing" // a scheduled answer: stop it
  | "stop_automation" // a personal journey step Marley set up: remove it
  | "sent_message"; // already sent: can't be recalled (honest refusal + correction offer)

export type ActivityInput = {
  orgId: string;
  userId?: string | null;
  candidateId?: string | null;
  kind: string;
  text: string;
  detail?: Record<string, unknown>;
  undoKind?: UndoKind | null;
  undoRef?: string | null;
  now?: Date;
};

export async function logActivity(db: MarleyDb, a: ActivityInput) {
  return db.marleyActivity.create({
    data: {
      orgId: a.orgId, userId: a.userId ?? "", candidateId: a.candidateId ?? null, kind: a.kind, text: a.text.slice(0, 1000),
      detail: json(a.detail ?? {}), undoKind: a.undoKind ?? null, undoRef: a.undoRef ?? null, createdAt: a.now ?? new Date(),
    },
  });
}

/** r***@example.com */
export function maskEmail(email: string) {
  const [user, domain] = email.split("@");
  if (!domain) return "***";
  return `${user.slice(0, 1)}***@${domain}`;
}

/** +91******0000: keeps a leading + and the first two digits, and the last four. */
export function maskPhone(phone: string) {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7) return "******";
  return `${phone.trim().startsWith("+") ? "+" : ""}${digits.slice(0, 2)}${"*".repeat(digits.length - 6)}${digits.slice(-4)}`;
}

export function maskRecipient(channel: string, to: { email?: string | null; phone?: string | null }) {
  if (channel === "email") return to.email ? maskEmail(to.email) : "no email";
  if (channel === "whatsapp" || channel === "sms") return to.phone ? maskPhone(to.phone) : "no number";
  return "their joining page";
}

export const CHANNEL_WORDS: Record<string, string> = { whatsapp: "a WhatsApp message", sms: "a text message", email: "an email", web: "a message on their joining page" };

/** "10:42 AM" in the recruiter's time zone. */
export function clock(d: Date, timeZone: string) {
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone });
}

export function preview(text: string, max = 60) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

export async function listActivity(db: MarleyDb, q: { orgId: string; userId?: string; candidateId?: string; limit?: number }) {
  const where: Record<string, unknown> = { orgId: q.orgId };
  if (q.userId) where.userId = q.userId;
  if (q.candidateId) where.candidateId = q.candidateId;
  return db.marleyActivity.findMany({ where, orderBy: { createdAt: "desc" }, take: Math.min(q.limit ?? 30, 200) });
}
