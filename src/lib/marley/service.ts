// Marley's cards: store proposals, take the recruiter's yes or no, run the step (through
// the hold window when undo is on), and do it automatically only where the recruiter
// switched that kind on through the trust dial.
import { CHANNEL_WORDS, clock, logActivity, preview } from "./activity";
import { featureOn, marleyOn } from "./config";
import type { MarleyEffects, SuggestionRow } from "./effects";
import { parseFacts } from "./facts";
import { isTrustEligible, SUGGESTION_KINDS, type SuggestionKind } from "./kinds";
import { getPrefs } from "./prefs";
import { KIND_COOLDOWN_DAYS, proposeFor, type Proposal } from "./suggest";
import type { CandidateSnapshot } from "./facts";
import type { MarleyDb } from "./store";
import { json, parseJson } from "./store";

const DAY = 86_400_000;

export type Actor = { userId: string; name: string };

/** When a new card reaches the recruiter: now (urgent, or batching off) or in the morning card. */
export function deliveryPlan(urgency: string, batchLowUrgency: boolean, digestOn: boolean): "now" | "morning" {
  return urgency === "urgent" || !digestOn || !batchLowUrgency ? "now" : "morning";
}

/**
 * Store what Marley would raise for these joiners. An open card with the same key is
 * refreshed; a decided one is never raised again; a reminder isn't raised again for the
 * same joiner within its cooldown; open cards whose reason has gone are closed.
 */
export async function syncSuggestions(db: MarleyDb, effects: MarleyEffects, p: { snapshots: CandidateSnapshot[]; now?: Date; scope?: { orgId?: string } }) {
  const now = p.now ?? new Date();
  const summary = { created: 0, refreshed: 0, expired: 0, auto: 0 };
  if (!marleyOn()) return summary;
  const digestOn = featureOn("digest");
  for (const s of p.snapshots) {
    const proposals = proposeFor(s, now);
    const open = await db.marleySuggestion.findMany({ where: { orgId: s.orgId, candidateId: s.id, status: "open" } });
    const keys = new Set(proposals.map((x) => x.dedupeKey));
    for (const o of open) {
      if (!keys.has(o.dedupeKey)) {
        await db.marleySuggestion.update({ where: { id: o.id }, data: { status: "expired", updatedAt: now } });
        summary.expired++;
      }
    }
    for (const prop of proposals) {
      const existing = await db.marleySuggestion.findFirst({ where: { orgId: s.orgId, dedupeKey: prop.dedupeKey } });
      if (existing) {
        if (existing.status === "expired") {
          // The same reason came back (e.g. engagement resumed): raise the card again.
          await db.marleySuggestion.update({ where: { id: existing.id }, data: { status: "open", facts: json(prop.facts), urgency: prop.urgency, urgencyReason: prop.urgencyReason, notifiedAt: prop.urgency === "urgent" || !digestOn ? now : null, digestedAt: null, updatedAt: now } });
          summary.refreshed++;
        } else if (existing.status === "open") {
          await db.marleySuggestion.update({ where: { id: existing.id }, data: { facts: json(prop.facts), urgency: prop.urgency, urgencyReason: prop.urgencyReason, updatedAt: now } });
          summary.refreshed++;
        }
        continue;
      }
      const cooldown = KIND_COOLDOWN_DAYS[prop.kind];
      if (cooldown) {
        const recent = await db.marleySuggestion.findFirst({ where: { orgId: s.orgId, candidateId: s.id, kind: prop.kind, createdAt: { gte: new Date(now.getTime() - cooldown * DAY) } } });
        if (recent) continue;
      }
      const created = await createCard(db, s.orgId, prop, now, digestOn);
      summary.created++;
      if (await maybeRunAutomatically(db, effects, created, now)) summary.auto++;
    }
  }
  // Joiners no longer pre-joining (joined, dropped, removed): close their open cards.
  if (p.scope) {
    const ids = new Set(p.snapshots.map((s) => s.id));
    const stale = await db.marleySuggestion.findMany({ where: { status: "open", ...(p.scope.orgId ? { orgId: p.scope.orgId } : {}) }, take: 5000 });
    for (const o of stale) {
      if (ids.has(o.candidateId)) continue;
      await db.marleySuggestion.update({ where: { id: o.id }, data: { status: "expired", updatedAt: now } });
      summary.expired++;
    }
  }
  return summary;
}

async function createCard(db: MarleyDb, orgId: string, prop: Proposal, now: Date, digestOn: boolean) {
  const prefs = await getPrefs(db, orgId, prop.recruiterId);
  const plan = deliveryPlan(prop.urgency, prefs.batch_low_urgency, digestOn);
  const row = await db.marleySuggestion.create({
    data: {
      orgId, candidateId: prop.candidateId, recruiterId: prop.recruiterId, kind: prop.kind, dedupeKey: prop.dedupeKey, status: "open",
      urgency: prop.urgency, urgencyReason: prop.urgencyReason, facts: json(prop.facts), params: json(prop.params),
      notifiedAt: plan === "now" ? now : null, createdAt: now, updatedAt: now,
    },
  });
  if (plan === "now" && prop.urgency === "urgent") {
    // In-app only in this build: the feed's "Needs you now" strip and the nav badge. Logged as a dry run.
    console.log(`[marley] urgent card ${row.id} for recruiter ${prop.recruiterId ?? "(unassigned)"}: ${prop.kind}`);
  }
  return row as SuggestionRow;
}

/** Trust dial: run a new card on its own only if the kind is eligible and its recruiter switched it on. */
async function maybeRunAutomatically(db: MarleyDb, effects: MarleyEffects, card: SuggestionRow, now: Date) {
  if (!featureOn("trust") || !card.recruiterId || !isTrustEligible(card.kind)) return false;
  const prefs = await getPrefs(db, card.orgId, card.recruiterId);
  if (!prefs.auto_kinds.includes(card.kind)) return false;
  const claimed = await db.marleySuggestion.updateMany({ where: { id: card.id, status: "open" }, data: { status: "accepted", auto: true, updatedAt: now } });
  if (claimed.count !== 1) return false;
  await runAccepted(db, effects, { ...card, status: "accepted" }, { userId: card.recruiterId, name: "Marley" }, now, { auto: true });
  return true;
}

export type DecideResult = { ok: true; sentence: string; status: string } | { ok: false; error: string };

/**
 * The recruiter's yes or no on a card. Only cards in the recruiter's own workspace, only
 * while open; a double tap can't run a step twice (the card is claimed first).
 */
export async function decideSuggestion(
  db: MarleyDb,
  effects: MarleyEffects,
  p: { orgId: string; actor: Actor; suggestionId: string; accept: boolean; body?: string; now?: Date },
): Promise<DecideResult> {
  const now = p.now ?? new Date();
  if (!marleyOn()) return { ok: false, error: "Marley isn't switched on." };
  const card = (await db.marleySuggestion.findFirst({ where: { id: p.suggestionId, orgId: p.orgId } })) as SuggestionRow | null;
  if (!card) return { ok: false, error: "That card isn't there any more." };
  if (card.status !== "open") return { ok: false, error: "That card has already been answered." };
  const facts = parseFacts(card.facts);
  const name = facts?.firstName ?? "the joiner";

  if (!p.accept) {
    const claimed = await db.marleySuggestion.updateMany({ where: { id: card.id, status: "open" }, data: { status: "declined", decidedAt: now, decidedBy: p.actor.userId, updatedAt: now } });
    if (claimed.count !== 1) return { ok: false, error: "That card has already been answered." };
    const sentence = `Okay, I'll leave that with you. I won't ask about it again for ${name}.`;
    await logActivity(db, { orgId: card.orgId, userId: p.actor.userId, candidateId: card.candidateId, kind: "declined", text: `You said no to "${cardTitle(card)}".`, undoKind: "reopen_card", undoRef: card.id, now });
    return { ok: true, sentence, status: "declined" };
  }

  let params = parseJson<Record<string, unknown>>(card.params, {});
  if (card.kind === "correction") {
    const body = (p.body ?? "").trim();
    if (!body) return { ok: false, error: "Write the correction first." };
    params = { ...params, body: body.slice(0, 2000) };
  }
  if (card.kind === "date_change_review" && !params.requestedDate) return { ok: false, error: "There's no new date to approve. Open the joiner's page to pick one." };

  const claimed = await db.marleySuggestion.updateMany({
    where: { id: card.id, status: "open" },
    data: { status: "accepted", decidedAt: now, decidedBy: p.actor.userId, params: json(params), updatedAt: now },
  });
  if (claimed.count !== 1) return { ok: false, error: "That card has already been answered." };
  const r = await runAccepted(db, effects, { ...card, status: "accepted", params: json(params), decidedBy: p.actor.userId }, p.actor, now, { auto: false });
  return r.ok ? { ok: true, sentence: r.sentence, status: r.status } : { ok: false, error: r.sentence };
}

function cardTitle(card: SuggestionRow) {
  const kind = card.kind as SuggestionKind;
  const name = parseFacts(card.facts)?.firstName ?? "the joiner";
  return `${SUGGESTION_KINDS[kind]?.label ?? kind} for ${name}`.replace(/^./, (c) => c.toUpperCase());
}

/**
 * Run an accepted card. Candidate-facing steps wait in the hold window when undo is on
 * (the recruiter can still say "undo that"); everything else runs now.
 */
export async function runAccepted(db: MarleyDb, effects: MarleyEffects, card: SuggestionRow, actor: Actor, now: Date, opts: { auto: boolean }) {
  const kind = card.kind as SuggestionKind;
  const facts = parseFacts(card.facts);
  const name = facts?.firstName ?? "the joiner";
  const companion = facts?.companionName ?? "Sanya";
  const org = await effects.org(card.orgId);
  const tz = (await getPrefs(db, card.orgId, actor.userId)).timezone ?? org?.timezone ?? "UTC";
  const by = opts.auto ? `Marley did this on its own (you switched ${SUGGESTION_KINDS[kind].label} on)` : "You said yes";

  if (featureOn("undo") && SUGGESTION_KINDS[kind]?.candidateFacing) {
    const prefs = await getPrefs(db, card.orgId, card.recruiterId ?? actor.userId);
    if (prefs.hold_seconds > 0) {
      const sendAt = new Date(now.getTime() + prefs.hold_seconds * 1000);
      const held = await db.marleyHeldSend.create({
        data: { orgId: card.orgId, suggestionId: card.id, candidateId: card.candidateId, userId: actor.userId, actorName: actor.name, sendAt, status: "held", createdAt: now },
      });
      await db.marleySuggestion.update({ where: { id: card.id }, data: { status: "held", updatedAt: now } });
      const text = `${companion} will message ${name} about ${SUGGESTION_KINDS[kind].label.replace(/s$/, "")} at ${clock(sendAt, tz)} unless you say "undo that". ${by}.`;
      await logActivity(db, { orgId: card.orgId, userId: actor.userId, candidateId: card.candidateId, kind: opts.auto ? "auto_held" : "held", text, detail: { suggestionId: card.id, sendAt: sendAt.toISOString() }, undoKind: "cancel_held", undoRef: held.id, now });
      return { ok: true as const, status: "held", sentence: `Done. ${companion} will send it at ${clock(sendAt, tz)}; say "undo that" before then to stop it.` };
    }
  }
  return executeNow(db, effects, card, actor, now, { auto: opts.auto, tz });
}

async function executeNow(db: MarleyDb, effects: MarleyEffects, card: SuggestionRow, actor: Actor, now: Date, opts: { auto: boolean; tz: string }) {
  const kind = card.kind as SuggestionKind;
  const facts = parseFacts(card.facts);
  const name = facts?.firstName ?? "the joiner";
  const companion = facts?.companionName ?? "Sanya";
  const r = await effects.execute(card, actor, now);
  if (!r.ok) {
    await db.marleySuggestion.update({ where: { id: card.id }, data: { status: "failed", result: json({ reason: r.reason }), executedAt: now, updatedAt: now } });
    await logActivity(db, { orgId: card.orgId, userId: actor.userId, candidateId: card.candidateId, kind: "failed", text: `Couldn't ${SUGGESTION_KINDS[kind].label.replace(/s$/, "")} for ${name}: ${r.reason}.`, now });
    return { ok: false as const, status: "failed", sentence: `I couldn't do that: ${r.reason}.` };
  }
  await db.marleySuggestion.update({
    where: { id: card.id },
    data: { status: opts.auto ? "auto_done" : "done", result: json({ text: r.text, sent: r.sent ?? null }), executedAt: now, updatedAt: now },
  });
  if (r.sent) {
    const dry = r.sent.delivery === "simulated" ? " (simulated: no provider is configured, so nothing left the app)" : "";
    const text = `${companion} sent ${name} (${r.sent.toMasked}) ${CHANNEL_WORDS[r.sent.channel] ?? "a message"} at ${clock(now, opts.tz)}: "${preview(r.sent.body)}"${dry}.${opts.auto ? " Marley did this on its own." : ""}`;
    await logActivity(db, {
      orgId: card.orgId, userId: actor.userId, candidateId: card.candidateId, kind: opts.auto ? "auto_sent" : "sent", text,
      detail: { suggestionId: card.id, channel: r.sent.channel, toMasked: r.sent.toMasked, body: r.sent.body, messageId: r.sent.messageId, delivery: r.sent.delivery, at: now.toISOString() },
      undoKind: "sent_message", undoRef: r.sent.messageId, now,
    });
    return { ok: true as const, status: opts.auto ? "auto_done" : "done", sentence: `Done. ${companion} messaged ${name}.` };
  }
  await logActivity(db, { orgId: card.orgId, userId: actor.userId, candidateId: card.candidateId, kind: "done", text: `${r.text} ${opts.auto ? "Marley did this on its own." : "You said yes."}`, detail: { suggestionId: card.id }, now });
  return { ok: true as const, status: "done", sentence: `Done. ${r.text}` };
}

/**
 * Send held steps whose window has passed. Re-checks what can change in a minute (the
 * joiner's status, opt-out); quiet hours keep it held until they end.
 */
export async function releaseDueHeld(db: MarleyDb, effects: MarleyEffects, now = new Date()) {
  const out = { sent: 0, blocked: 0, deferred: 0 };
  if (!featureOn("undo")) return out;
  const due = await db.marleyHeldSend.findMany({ where: { status: "held", sendAt: { lte: now } }, orderBy: { sendAt: "asc" }, take: 200 });
  for (const h of due) {
    const card = (await db.marleySuggestion.findFirst({ where: { id: h.suggestionId, orgId: h.orgId } })) as SuggestionRow & { auto?: boolean } | null;
    if (!card) { await db.marleyHeldSend.update({ where: { id: h.id }, data: { status: "cancelled", reason: "card removed" } }); continue; }
    const state = await effects.sendState(h.candidateId, now);
    if (!state.canSend && card.kind !== "date_change_review") {
      await db.marleyHeldSend.update({ where: { id: h.id }, data: { status: "blocked", reason: state.reason ?? "can't send", releasedAt: now } });
      await db.marleySuggestion.update({ where: { id: card.id }, data: { status: "blocked", result: json({ reason: state.reason }), updatedAt: now } });
      await logActivity(db, { orgId: h.orgId, userId: h.userId, candidateId: h.candidateId, kind: "blocked", text: `Held, then stopped before sending: ${state.reason}.`, now });
      out.blocked++;
      continue;
    }
    if (state.quiet) { out.deferred++; continue; }
    const claimed = await db.marleyHeldSend.updateMany({ where: { id: h.id, status: "held" }, data: { status: "sending", releasedAt: now } });
    if (claimed.count !== 1) continue;
    const org = await effects.org(h.orgId);
    const tz = (await getPrefs(db, h.orgId, h.userId)).timezone ?? org?.timezone ?? "UTC";
    const r = await executeNow(db, effects, card, { userId: h.userId, name: h.actorName || "Marley" }, now, { auto: Boolean(card.auto), tz });
    await db.marleyHeldSend.update({ where: { id: h.id }, data: { status: r.ok ? "sent" : "failed" } });
    if (r.ok) out.sent++;
  }
  return out;
}
