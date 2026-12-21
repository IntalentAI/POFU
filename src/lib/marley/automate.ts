// Repeated manual work. Marley looks at the messages a recruiter keeps sending by hand at
// the same point in the journey (e.g. a note to every joiner the day before they start)
// and offers, once, to make it a step of their joiners' journey. On a yes it becomes a
// personal step in POFU's own journeys (CampaignStep with ownerUserId), planned and sent by
// the existing scheduler. Only plain messages: never statuses, dates, offers or money.
import { checkReply } from "../ai/guard";
import { daysBetween } from "../dates";
import { logActivity } from "./activity";
import { featureOn } from "./config";
import { getPrefs } from "./prefs";
import type { MarleyDb } from "./store";
import { json, parseJson } from "./store";

const DAY = 86_400_000;
const CONSISTENCY = 0.8;
const COOLDOWN_DAYS = 30;
const LAPSE_DAYS = 14;
const MAX_OFFSET = 60;

export type ManualMessage = { candidateId: string; firstName: string; body: string; sentAt: Date; joiningDate: Date; offerAcceptedAt: Date };
export type RecruiterJoiner = { candidateId: string; joiningDate: Date; offerAcceptedAt: Date };
export type Anchor = "before_joining" | "after_acceptance";
export type ManualPattern = { key: string; anchor: Anchor; offset: number; occurrences: number; eligible: number; consistency: number; template: string };

/** Never offered: anything about pay, offers, outcomes, dates being approved, links or contact details. */
const FORBIDDEN_RE =
  /\b(salary|pay|paid|payment|ctc|compensation|bonus|package|stipend|lpa|lakhs?|crores?|negotiat\w*|offer letter|counter ?offer|rescind\w*|withdraw\w*|reject\w*|terminat\w*|hired|joined|no longer)\b|[$₹€£¥]|(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+|\+?\d[\d\s-]{7,}\d/i;

/** A message body may become a journey step: no forbidden words and it passes the companion's output check. */
export function forbiddenReason(body: string): string | null {
  const t = body.trim();
  if (!t) return "the message is empty";
  if (t.length > 1000) return "the message is too long";
  if (FORBIDDEN_RE.test(t)) return "it mentions pay, terms, an outcome, a link or contact details";
  if (checkReply(t).length) return "it reads like a commitment Sanya must not make";
  return null;
}

/** Replace the joiner's first name with {{firstName}} so the text fits every joiner. */
export function toTemplate(body: string, firstName: string) {
  const name = firstName.trim();
  if (!name) return body.trim();
  return body.trim().replace(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), "{{firstName}}");
}

/**
 * Pure. Per recruiter: their own manual messages in the window, grouped by the journey
 * point they were sent at (days before joining, or days after acceptance). A pattern needs
 * at least `minOccurrences` different joiners and consistency: the recruiter did it for at
 * least 80% of their joiners who passed that point in the window. `eligible` is the
 * look-back ("would have gone to N joiners").
 */
export function detectManualPatterns(messages: ManualMessage[], joiners: RecruiterJoiner[], now: Date, opts: { minOccurrences: number; windowDays: number }): ManualPattern[] {
  const since = now.getTime() - opts.windowDays * DAY;
  const inWindow = messages.filter((m) => m.sentAt.getTime() >= since && m.sentAt <= now);
  const buckets = new Map<string, { anchor: Anchor; offset: number; byCandidate: Map<string, ManualMessage> }>();
  for (const m of inWindow) {
    const before = daysBetween(m.sentAt, m.joiningDate);
    const after = daysBetween(m.offerAcceptedAt, m.sentAt);
    const add = (anchor: Anchor, offset: number) => {
      if (offset < 0 || offset > MAX_OFFSET || (anchor === "after_acceptance" && offset === 0)) return;
      const key = `${anchor}:${offset}`;
      const b = buckets.get(key) ?? { anchor, offset, byCandidate: new Map() };
      const prev = b.byCandidate.get(m.candidateId);
      if (!prev || prev.sentAt < m.sentAt) b.byCandidate.set(m.candidateId, m);
      buckets.set(key, b);
    };
    add("before_joining", before);
    add("after_acceptance", after);
  }
  const out: ManualPattern[] = [];
  for (const [key, b] of buckets) {
    const occurrences = b.byCandidate.size;
    if (occurrences < opts.minOccurrences) continue;
    const pointOf = (j: RecruiterJoiner) => (b.anchor === "before_joining" ? j.joiningDate.getTime() - b.offset * DAY : j.offerAcceptedAt.getTime() + b.offset * DAY);
    const eligible = Math.max(occurrences, joiners.filter((j) => pointOf(j) >= since - DAY && pointOf(j) <= now.getTime()).length);
    const consistency = occurrences / eligible;
    if (consistency < CONSISTENCY) continue;
    const latest = [...b.byCandidate.values()].sort((x, y) => y.sentAt.getTime() - x.sentAt.getTime())[0];
    const template = toTemplate(latest.body, latest.firstName);
    if (forbiddenReason(template)) continue;
    out.push({ key, anchor: b.anchor, offset: b.offset, occurrences, eligible, consistency, template });
  }
  out.sort((a, b) => b.occurrences - a.occurrences || b.consistency - a.consistency || (a.anchor === "before_joining" ? -1 : 1));
  // The same messages can fit two journey points (e.g. 1 day before joining = 29 days after
  // accepting): keep only the best explanation of each set of joiners.
  const kept: ManualPattern[] = [];
  const covered: Set<string>[] = [];
  for (const p of out) {
    const ids = buckets.get(p.key)!.byCandidate;
    if (covered.some((c) => [...ids.keys()].every((id) => c.has(id)))) continue;
    kept.push(p);
    covered.push(new Set(ids.keys()));
  }
  return kept;
}

export function pointWords(anchor: Anchor, offset: number) {
  if (anchor === "before_joining") return offset === 0 ? "on their first day" : offset === 1 ? "the day before they join" : `${offset} days before they join`;
  return offset === 1 ? "the day after they accept" : `${offset} days after they accept`;
}

export function automationOfferText(p: ManualPattern, windowDays: number, companion: string) {
  const weeks = windowDays % 7 === 0 ? `${windowDays / 7} week${windowDays === 7 ? "" : "s"}` : `${windowDays} days`;
  return `You've messaged ${p.occurrences} of your joiners yourself ${pointWords(p.anchor, p.offset)} in the last ${weeks}. Want ${companion} to send it as part of their journey from now on? Looking back, it would have gone to ${p.eligible} joiner${p.eligible === 1 ? "" : "s"} in the last ${weeks}.`;
}

// --- the journey side (POFU's own campaign steps) ----------------------------------------

export type JourneyPort = {
  /** Add a personal step for this recruiter's joiners to every journey in the workspace, and replan their schedules. */
  addPersonalStep(p: { orgId: string; userId: string; key: string; anchor: Anchor; offset: number; body: string }): Promise<{ steps: number }>;
  /** Remove it again and cancel anything it had scheduled. */
  removePersonalStep(p: { orgId: string; key: string }): Promise<{ steps: number }>;
};

export type ManualSource = {
  messages(p: { orgId: string; userId: string; since: Date }): Promise<ManualMessage[]>;
  joiners(p: { orgId: string; userId: string; since: Date }): Promise<RecruiterJoiner[]>;
};

/** Replaced by the app wiring (automate-deps.ts); tests pass their own. */
export const automateDeps: { journey: JourneyPort | null } = { journey: null };

const stepKey = (offerId: string) => `marley_${offerId}`;

type OfferRow = { id: string; orgId: string; userId: string; patternKey: string; anchor: string; offset: number; template: string; status: string; message: string; decidedAt: Date | null; cooldownUntil: Date | null };

/** Detect this recruiter's patterns and make at most one offer. */
export async function detectAndOffer(db: MarleyDb, source: ManualSource, p: { orgId: string; userId: string; companionName: string; now?: Date }) {
  const now = p.now ?? new Date();
  if (!featureOn("automate")) return null;
  const prefs = await getPrefs(db, p.orgId, p.userId);
  if (!prefs.automation_offers) return null;
  const offers = (await db.marleyAutomationOffer.findMany({ where: { orgId: p.orgId, userId: p.userId } })) as OfferRow[];
  if (offers.some((o) => o.status === "offered")) return null;
  const since = new Date(now.getTime() - prefs.automation_window_days * DAY);
  const [messages, joiners] = await Promise.all([source.messages({ ...p, since }), source.joiners({ ...p, since })]);
  for (const pattern of detectManualPatterns(messages, joiners, now, { minOccurrences: prefs.automation_min_occurrences, windowDays: prefs.automation_window_days })) {
    const same = offers.filter((o) => o.patternKey === pattern.key);
    if (same.some((o) => o.status === "accepted")) continue;
    if (same.some((o) => o.cooldownUntil && o.cooldownUntil > now)) continue;
    const message = automationOfferText(pattern, prefs.automation_window_days, p.companionName);
    const row = await db.marleyAutomationOffer.create({
      data: {
        orgId: p.orgId, userId: p.userId, patternKey: pattern.key, anchor: pattern.anchor, offset: pattern.offset, template: pattern.template,
        message, evidence: json({ occurrences: pattern.occurrences, eligible: pattern.eligible, consistency: Math.round(pattern.consistency * 100) / 100, windowDays: prefs.automation_window_days }),
        status: "offered", createdAt: now,
      },
    });
    await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "automation_offered", text: message, detail: { offerId: row.id, pattern: pattern.key }, now });
    return row;
  }
  return null;
}

/** Yes (optionally with the recruiter's edited text) or no. The offer is claimed first, so a double tap can't add two steps. */
export async function answerAutomationOffer(db: MarleyDb, p: { orgId: string; userId: string; offerId: string; accept: boolean; body?: string; now?: Date; journey?: JourneyPort }) {
  const now = p.now ?? new Date();
  if (!featureOn("automate")) return { ok: false as const, sentence: "That isn't switched on." };
  const offer = (await db.marleyAutomationOffer.findFirst({ where: { id: p.offerId, orgId: p.orgId, userId: p.userId } })) as OfferRow | null;
  if (!offer || offer.status !== "offered") return { ok: false as const, sentence: "That suggestion isn't open any more." };
  if (!p.accept) {
    await db.marleyAutomationOffer.update({ where: { id: offer.id }, data: { status: "declined", decidedAt: now, cooldownUntil: new Date(now.getTime() + COOLDOWN_DAYS * DAY) } });
    const sentence = `No problem, I'll leave it with you. I won't suggest that again for ${COOLDOWN_DAYS} days.`;
    await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "automation_declined", text: sentence, now });
    return { ok: true as const, sentence };
  }
  const body = (p.body ?? offer.template).trim();
  const bad = forbiddenReason(body);
  if (bad) return { ok: false as const, sentence: `I can't add that as a journey step: ${bad}. Change the text and try again.` };
  const journey = p.journey ?? automateDeps.journey;
  if (!journey) return { ok: false as const, sentence: "Journeys can't be changed from here right now." };
  const claimed = await db.marleyAutomationOffer.updateMany({ where: { id: offer.id, status: "offered" }, data: { status: "accepted", decidedAt: now, template: body } });
  if (claimed.count !== 1) return { ok: false as const, sentence: "That suggestion isn't open any more." };
  const r = await journey.addPersonalStep({ orgId: p.orgId, userId: p.userId, key: stepKey(offer.id), anchor: offer.anchor as Anchor, offset: offer.offset, body });
  if (r.steps === 0) {
    await db.marleyAutomationOffer.update({ where: { id: offer.id }, data: { status: "failed" } });
    return { ok: false as const, sentence: "There's no journey in the workspace to add it to." };
  }
  const sentence = `Done. Your joiners will get that message ${pointWords(offer.anchor as Anchor, offer.offset)} as part of their journey. Tell me any time to stop it.`;
  await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "automation_on", text: sentence, detail: { offerId: offer.id, steps: r.steps }, undoKind: "stop_automation", undoRef: offer.id, now });
  return { ok: true as const, sentence };
}

export async function stopAutomation(db: MarleyDb, p: { orgId: string; userId: string; offerId: string; now?: Date; journey?: JourneyPort }) {
  const now = p.now ?? new Date();
  const offer = (await db.marleyAutomationOffer.findFirst({ where: { id: p.offerId, orgId: p.orgId, userId: p.userId } })) as OfferRow | null;
  if (!offer || offer.status !== "accepted") return { ok: false as const, sentence: "That isn't running for you." };
  const journey = p.journey ?? automateDeps.journey;
  if (!journey) return { ok: false as const, sentence: "Journeys can't be changed from here right now." };
  await journey.removePersonalStep({ orgId: p.orgId, key: stepKey(offer.id) });
  await db.marleyAutomationOffer.update({ where: { id: offer.id }, data: { status: "stopped", cooldownUntil: new Date(now.getTime() + COOLDOWN_DAYS * DAY) } });
  const sentence = `Done. I've taken that message out of your joiners' journeys; nothing more of it will be sent. Anything already sent stays sent.`;
  await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "automation_stopped", text: sentence, detail: { offerId: offer.id }, now });
  return { ok: true as const, sentence };
}

/** Lapse offers nobody answered in 14 days (counts as a no for the cooldown). */
export async function lapseAutomationOffers(db: MarleyDb, now = new Date()) {
  const stale = await db.marleyAutomationOffer.findMany({ where: { status: "offered", createdAt: { lte: new Date(now.getTime() - LAPSE_DAYS * DAY) } } });
  for (const o of stale) await db.marleyAutomationOffer.update({ where: { id: o.id }, data: { status: "lapsed", cooldownUntil: new Date(now.getTime() + COOLDOWN_DAYS * DAY) } });
  return stale.length;
}

export const parseEvidence = (s: unknown) => parseJson<{ occurrences: number; eligible: number; windowDays: number } | null>(s, null);
