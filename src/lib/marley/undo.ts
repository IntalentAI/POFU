// "Undo that". Held sends are cancelled before they go; a "no" on a card is taken back;
// preference changes are put back if nobody changed them since; scheduled answers and
// personal journey steps Marley set up are stopped. A message that already went out can't
// be recalled: Marley says so plainly and offers to send a correction.
import { clock, logActivity } from "./activity";

const SHORT_CHANNEL: Record<string, string> = { whatsapp: "WhatsApp", sms: "text", email: "email", web: "joining-page message" };
import { featureOn } from "./config";
import { parseFacts } from "./facts";
import { revertPref, getPrefs, type PrefKey } from "./prefs";
import type { MarleyDb } from "./store";
import { json, parseJson } from "./store";
import { stopStandingRequest } from "./asks";
import { stopAutomation } from "./automate";

export type UndoResult = {
  ok: boolean;
  sentence: string;
  reason?: "already_sent" | "sending_now" | "changed_since" | "not_found" | "not_undoable" | "off" | "simulated";
  followUp?: { kind: "send_correction"; candidateId: string; messageId: string; suggestionId: string | null };
};

type ActivityRow = { id: string; orgId: string; userId: string; candidateId: string | null; kind: string; text: string; detail: string; undoKind: string | null; undoRef: string | null; undoneAt: Date | null; createdAt: Date };

/** Undo one entry of the recruiter's own log. */
export async function undoActivity(db: MarleyDb, p: { orgId: string; userId: string; activityId: string; timezone?: string; now?: Date }): Promise<UndoResult> {
  const now = p.now ?? new Date();
  if (!featureOn("undo")) return { ok: false, reason: "off", sentence: "Undo isn't switched on in this workspace." };
  const a = (await db.marleyActivity.findFirst({ where: { id: p.activityId, orgId: p.orgId, userId: p.userId } })) as ActivityRow | null;
  if (!a) return { ok: false, reason: "not_found", sentence: "I can't find that step in your log." };
  if (a.undoneAt) return { ok: false, reason: "not_undoable", sentence: "That's already been undone." };
  const tz = p.timezone ?? "UTC";
  const result = await undoOne(db, a, p.userId, tz, now);
  if (result.ok) await db.marleyActivity.update({ where: { id: a.id }, data: { undoneAt: now } });
  await logActivity(db, {
    orgId: p.orgId, userId: p.userId, candidateId: a.candidateId, kind: result.ok ? "undone" : "undo_refused", text: result.sentence,
    detail: { activityId: a.id, reason: result.reason ?? null }, now,
  });
  return result;
}

/** "Undo that": the recruiter's most recent step that can be undone (or answered honestly). */
export async function undoLatest(db: MarleyDb, p: { orgId: string; userId: string; timezone?: string; now?: Date }): Promise<UndoResult> {
  if (!featureOn("undo")) return { ok: false, reason: "off", sentence: "Undo isn't switched on in this workspace." };
  const latest = await db.marleyActivity.findFirst({
    where: { orgId: p.orgId, userId: p.userId, undoKind: { not: null }, undoneAt: null },
    orderBy: { createdAt: "desc" },
  });
  if (!latest) return { ok: false, reason: "not_found", sentence: "There's nothing of yours I can undo right now." };
  return undoActivity(db, { ...p, activityId: latest.id });
}

async function undoOne(db: MarleyDb, a: ActivityRow, userId: string, tz: string, now: Date): Promise<UndoResult> {
  const detail = parseJson<Record<string, unknown>>(a.detail, {});
  switch (a.undoKind) {
    case "cancel_held": {
      const held = await db.marleyHeldSend.findFirst({ where: { id: a.undoRef ?? "", orgId: a.orgId } });
      if (!held) return { ok: false, reason: "not_found", sentence: "I can't find that message any more." };
      const card = await db.marleySuggestion.findFirst({ where: { id: held.suggestionId, orgId: a.orgId } });
      const name = parseFacts(card?.facts)?.firstName ?? "the joiner";
      if (held.status === "held") {
        const c = await db.marleyHeldSend.updateMany({ where: { id: held.id, status: "held" }, data: { status: "cancelled", cancelledAt: now, reason: "undone by recruiter" } });
        if (c.count === 1) {
          if (card) await db.marleySuggestion.update({ where: { id: card.id }, data: { status: "undone", updatedAt: now } });
          return { ok: true, sentence: `Done. I stopped it before it went: nothing was sent to ${name}.` };
        }
      }
      if (held.status === "sending") return { ok: false, reason: "sending_now", sentence: `It's being sent to ${name} right now, so I can't stop it.` };
      if (held.status === "sent") {
        const sent = await db.marleyActivity.findFirst({ where: { orgId: a.orgId, undoKind: "sent_message", candidateId: held.candidateId, createdAt: { gte: held.createdAt } }, orderBy: { createdAt: "asc" } });
        if (sent) return refuseSent(sent as ActivityRow, tz);
      }
      return { ok: false, reason: "not_undoable", sentence: "That message isn't waiting any more, so there's nothing to stop." };
    }
    case "sent_message":
      return refuseSent(a, tz);
    case "reopen_card": {
      const card = await db.marleySuggestion.findFirst({ where: { id: a.undoRef ?? "", orgId: a.orgId } });
      if (!card || card.status !== "declined") return { ok: false, reason: "not_undoable", sentence: "That card can't be put back any more." };
      await db.marleySuggestion.update({ where: { id: card.id }, data: { status: "open", decidedAt: null, decidedBy: null, updatedAt: now } });
      return { ok: true, sentence: `Done. The card for ${parseFacts(card.facts)?.firstName ?? "the joiner"} is back in your feed.` };
    }
    case "revert_pref": {
      const key = detail.key as PrefKey;
      const r = await revertPref(db, { orgId: a.orgId, forUserId: String(detail.forUserId ?? ""), key, before: detail.before, after: detail.after, actorUserId: userId, now });
      if (!r.ok) return { ok: false, reason: "changed_since", sentence: "That setting has been changed since, so I've left it as it is." };
      return { ok: true, sentence: `Done. I've put that back the way it was.` };
    }
    case "stop_standing": {
      const r = await stopStandingRequest(db, { orgId: a.orgId, userId, requestId: a.undoRef ?? "", now });
      return { ok: r.ok, sentence: r.sentence, reason: r.ok ? undefined : "not_undoable" };
    }
    case "stop_automation": {
      const r = await stopAutomation(db, { orgId: a.orgId, userId, offerId: a.undoRef ?? "", now });
      return { ok: r.ok, sentence: r.sentence, reason: r.ok ? undefined : "not_undoable" };
    }
    default:
      return { ok: false, reason: "not_undoable", sentence: "That step can't be undone from here." };
  }
}

function refuseSent(sent: ActivityRow, tz: string): UndoResult {
  const d = parseJson<Record<string, unknown>>(sent.detail, {});
  const card = typeof d.suggestionId === "string" ? d.suggestionId : null;
  const m = /^(.+?) sent (.+?) \(/.exec(sent.text);
  const companion = m?.[1] ?? "Sanya";
  const name = m?.[2] ?? "the joiner";
  if (d.delivery === "simulated") {
    return { ok: false, reason: "simulated", sentence: `Nothing reached ${name}: no messaging provider is configured, so that message was only simulated in the app.` };
  }
  const at = typeof d.at === "string" ? clock(new Date(d.at), tz) : clock(sent.createdAt, tz);
  const what = SHORT_CHANNEL[String(d.channel)] ?? "message";
  return {
    ok: false, reason: "already_sent",
    sentence: `I can't recall a sent message. ${companion}'s ${what} reached ${name} at ${at}. Want me to send a correction?`,
    followUp: { kind: "send_correction", candidateId: sent.candidateId ?? "", messageId: String(d.messageId ?? ""), suggestionId: card },
  };
}

/** After an honest "can't recall", put a correction card in the feed for the recruiter to write and send. */
export async function offerCorrection(db: MarleyDb, p: { orgId: string; userId: string; candidateId: string; messageId: string; suggestionId: string | null; now?: Date }) {
  const now = p.now ?? new Date();
  const dedupeKey = `correction:${p.messageId}`;
  const existing = await db.marleySuggestion.findFirst({ where: { orgId: p.orgId, dedupeKey } });
  if (existing) return existing;
  const original = p.suggestionId ? await db.marleySuggestion.findFirst({ where: { id: p.suggestionId, orgId: p.orgId } }) : null;
  const facts = parseFacts(original?.facts);
  if (!facts) return null;
  return db.marleySuggestion.create({
    data: {
      orgId: p.orgId, candidateId: p.candidateId, recruiterId: p.userId, kind: "correction", dedupeKey, status: "open", urgency: "normal",
      urgencyReason: null, facts: json({ ...facts, kind: "correction", candidateQuote: null }), params: json({ messageId: p.messageId }),
      notifiedAt: now, createdAt: now, updatedAt: now,
    },
  });
}

/** The recruiter's time zone for log sentences. */
export async function recruiterTimeZone(db: MarleyDb, orgId: string, userId: string, orgTimeZone: string) {
  return (await getPrefs(db, orgId, userId)).timezone ?? orgTimeZone;
}
