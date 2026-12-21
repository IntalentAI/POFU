// Recurring asks. Marley notes the questions a recruiter asks it (per recruiter only;
// nothing is pooled), notices when one comes back on a rhythm (most Mondays, or every
// working day), and offers once to have the answer ready on that schedule. Answers are
// information only: nothing is sent or changed.
import { logActivity } from "./activity";
import { featureOn } from "./config";
import { fmtTime, localParts, minutesOf } from "./digest";
import { getPrefs } from "./prefs";
import type { MarleyDb } from "./store";
import { json, parseJson } from "./store";

const DAY = 86_400_000;
const WINDOW_DAYS = 28;
const REPEAT_MINUTES = 10;
const RETAIN_DAYS = 90;
const OFFER_LAPSE_DAYS = 14;
const COOLDOWN_DAYS = 30;

/** Questions Marley can answer and so may offer to bring on a schedule. */
export const ASK_INTENTS = {
  joining_this_week: { question: "Who joins this week?", phrase: "who joins this week", ready: "the list of who joins this week" },
  unconfirmed: { question: "Who hasn't confirmed their joining date?", phrase: "who hasn't confirmed their joining date", ready: "the list of who hasn't confirmed" },
  documents_outstanding: { question: "Who still has documents outstanding?", phrase: "who still has documents outstanding", ready: "the list of who still has documents outstanding" },
  needs_attention: { question: "Who needs my attention?", phrase: "who needs your attention", ready: "the list of who needs your attention" },
  open_concerns: { question: "Which concerns are open?", phrase: "which concerns are open", ready: "the open concerns" },
} as const;
export type AskIntent = keyof typeof ASK_INTENTS;
export const isAskIntent = (k: string): k is AskIntent => Object.prototype.hasOwnProperty.call(ASK_INTENTS, k);

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export type Rhythm = { cadence: "weekly"; weekday: number; time: string; occasions: number } | { cadence: "weekdays"; time: string; occasions: number };

/** Week number (Monday-based) of a local date key, for counting distinct weeks. */
function weekOf(dateKey: string) {
  const d = new Date(`${dateKey}T00:00:00Z`);
  const monday = d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY;
  return Math.floor(monday / (7 * DAY));
}

/**
 * Pure: the rhythm of one recruiter's asks of one intent in the last 28 days, if any.
 * Weekly: the most-asked weekday (counting a day either side) in at least 3 different weeks.
 * Weekdays: on at least 10 different working days. Ready at the hour of the earliest ask,
 * between 7 AM and 8 PM local time.
 */
export function detectRhythm(asks: Date[], now: Date, timeZone: string): Rhythm | null {
  const recent = asks.filter((a) => a <= now && now.getTime() - a.getTime() <= WINDOW_DAYS * DAY).map((a) => localParts(a, timeZone));
  if (recent.length < 3) return null;
  const hour = Math.min(20, Math.max(7, Math.floor(Math.min(...recent.map((r) => r.minutes)) / 60)));
  const time = `${String(hour).padStart(2, "0")}:00`;
  const workingDays = new Set(recent.filter((r) => r.weekday >= 1 && r.weekday <= 5).map((r) => r.dateKey));
  let best: { weekday: number; weeks: number } | null = null;
  for (let wd = 0; wd < 7; wd++) {
    const near = (x: number) => x === wd || x === (wd + 1) % 7 || x === (wd + 6) % 7;
    const weeks = new Set(recent.filter((r) => near(r.weekday)).map((r) => weekOf(r.dateKey))).size;
    const exact = recent.filter((r) => r.weekday === wd).length;
    if (exact === 0) continue;
    if (!best || weeks > best.weeks || (weeks === best.weeks && exact > recent.filter((r) => r.weekday === best!.weekday).length)) best = { weekday: wd, weeks };
  }
  if (workingDays.size >= 10) return { cadence: "weekdays", time, occasions: workingDays.size };
  if (best && best.weeks >= 3) return { cadence: "weekly", weekday: best.weekday, time, occasions: best.weeks };
  return null;
}

export function rhythmWords(r: { cadence: string; weekday?: number | null; time: string }) {
  return r.cadence === "weekdays" ? `every working day at ${fmtTime(r.time)}` : `each ${DAY_NAMES[r.weekday ?? 1]} at ${fmtTime(r.time)}`;
}

export function offerText(intent: AskIntent, r: Rhythm) {
  const habit = r.cadence === "weekdays" ? "most working days" : `most ${DAY_NAMES[r.weekday]}s`;
  return `You ask ${ASK_INTENTS[intent].phrase} ${habit}. Want me to have it ready ${rhythmWords(r)}?`;
}

/** The next time a schedule is due, strictly after `after`, in the recruiter's zone. */
export function nextSlot(r: { cadence: string; weekday?: number | null; time: string }, after: Date, timeZone: string) {
  const target = minutesOf(r.time);
  // Walk forward in 15-minute steps: simple and correct across daylight-saving changes.
  for (let t = Math.ceil((after.getTime() + 1) / 900_000) * 900_000, i = 0; i < 8 * 96; t += 900_000, i++) {
    const l = localParts(new Date(t), timeZone);
    if (l.minutes !== target) continue;
    if (r.cadence === "weekdays" ? l.weekday >= 1 && l.weekday <= 5 : l.weekday === r.weekday) return new Date(t);
  }
  return new Date(after.getTime() + 7 * DAY);
}

// --- recording and offering -------------------------------------------------------------

/** Note a question the recruiter asked Marley. Repeats within 10 minutes count once. */
export async function recordAsk(db: MarleyDb, p: { orgId: string; userId: string; intent: string; now?: Date }) {
  const now = p.now ?? new Date();
  if (!featureOn("asks") || !isAskIntent(p.intent)) return { recorded: false };
  const prefs = await getPrefs(db, p.orgId, p.userId);
  if (!prefs.ask_suggestions) return { recorded: false };
  const recent = await db.marleyAsk.findFirst({ where: { orgId: p.orgId, userId: p.userId, intentKey: p.intent, createdAt: { gte: new Date(now.getTime() - REPEAT_MINUTES * 60_000) } } });
  if (recent) return { recorded: false };
  await db.marleyAsk.create({ data: { orgId: p.orgId, userId: p.userId, intentKey: p.intent, createdAt: now } });
  return { recorded: true };
}

/** Offer once, per recruiter, for the first habit found that has no schedule, open offer or cooldown. */
export async function offerForRecruiter(db: MarleyDb, p: { orgId: string; userId: string; timeZone: string; now?: Date }) {
  const now = p.now ?? new Date();
  if (!featureOn("asks")) return null;
  const prefs = await getPrefs(db, p.orgId, p.userId);
  if (!prefs.ask_suggestions) return null;
  const requests = await db.marleyStandingRequest.findMany({ where: { orgId: p.orgId, userId: p.userId } });
  if (requests.some((r: { status: string }) => r.status === "offered")) return null;
  const asks = await db.marleyAsk.findMany({ where: { orgId: p.orgId, userId: p.userId, createdAt: { gte: new Date(now.getTime() - WINDOW_DAYS * DAY) } } });
  for (const intent of Object.keys(ASK_INTENTS) as AskIntent[]) {
    const mine = requests.filter((r: { intentKey: string }) => r.intentKey === intent);
    if (mine.some((r: { status: string }) => r.status === "active")) continue;
    if (mine.some((r: { cooldownUntil: Date | null }) => r.cooldownUntil && r.cooldownUntil > now)) continue;
    const rhythm = detectRhythm(asks.filter((a: { intentKey: string }) => a.intentKey === intent).map((a: { createdAt: Date }) => a.createdAt), now, p.timeZone);
    if (!rhythm) continue;
    const message = offerText(intent, rhythm);
    const row = await db.marleyStandingRequest.create({
      data: {
        orgId: p.orgId, userId: p.userId, intentKey: intent, cadence: rhythm.cadence, weekday: rhythm.cadence === "weekly" ? rhythm.weekday : null,
        time: rhythm.time, timezone: p.timeZone, status: "offered", message, offeredAt: now, createdAt: now,
      },
    });
    await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "ask_offered", text: message, detail: { requestId: row.id, intent }, now });
    return row;
  }
  return null;
}

// --- answering offers and changing schedules (the plain-words tool calls these) ---------

type Req = { id: string; orgId: string; userId: string; intentKey: string; cadence: string; weekday: number | null; time: string; timezone: string; status: string };

export async function answerAskOffer(db: MarleyDb, p: { orgId: string; userId: string; requestId: string; accept: boolean; time?: string; weekday?: number; now?: Date }) {
  const now = p.now ?? new Date();
  const r = (await db.marleyStandingRequest.findFirst({ where: { id: p.requestId, orgId: p.orgId, userId: p.userId } })) as Req | null;
  if (!r || r.status !== "offered") return { ok: false as const, sentence: "That suggestion isn't open any more." };
  const intent = r.intentKey as AskIntent;
  if (!p.accept) {
    await db.marleyStandingRequest.update({ where: { id: r.id }, data: { status: "declined", decidedAt: now, cooldownUntil: new Date(now.getTime() + COOLDOWN_DAYS * DAY) } });
    const sentence = `No problem. I won't suggest that again for ${COOLDOWN_DAYS} days.`;
    await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "ask_declined", text: sentence, now });
    return { ok: true as const, sentence };
  }
  const time = p.time ?? r.time;
  const weekday = p.weekday ?? r.weekday;
  const schedule = { cadence: r.cadence, weekday, time };
  const nextRunAt = nextSlot(schedule, now, r.timezone);
  await db.marleyStandingRequest.update({ where: { id: r.id }, data: { status: "active", decidedAt: now, time, weekday, nextRunAt } });
  const sentence = `Done. I'll have ${ASK_INTENTS[intent].ready} ready for you ${rhythmWords(schedule)}.`;
  await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "ask_scheduled", text: sentence, detail: { requestId: r.id }, undoKind: "stop_standing", undoRef: r.id, now });
  return { ok: true as const, sentence };
}

export async function changeStandingTime(db: MarleyDb, p: { orgId: string; userId: string; requestId: string; time?: string; weekday?: number; cadence?: "weekly" | "weekdays"; now?: Date }) {
  const now = p.now ?? new Date();
  const r = (await db.marleyStandingRequest.findFirst({ where: { id: p.requestId, orgId: p.orgId, userId: p.userId } })) as Req | null;
  if (!r || r.status !== "active") return { ok: false as const, sentence: "I don't have that one on a schedule." };
  const before = rhythmWords(r);
  const next = { cadence: p.cadence ?? r.cadence, weekday: p.cadence === "weekdays" ? null : p.weekday ?? r.weekday ?? 1, time: p.time ?? r.time };
  await db.marleyStandingRequest.update({ where: { id: r.id }, data: { ...next, nextRunAt: nextSlot(next, now, r.timezone) } });
  const sentence = `Done. I'll have ${ASK_INTENTS[r.intentKey as AskIntent]?.ready ?? "it"} ready ${rhythmWords(next)} instead of ${before}.`;
  await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "ask_changed", text: sentence, detail: { requestId: r.id, before: { cadence: r.cadence, weekday: r.weekday, time: r.time }, after: next }, now });
  return { ok: true as const, sentence };
}

export async function stopStandingRequest(db: MarleyDb, p: { orgId: string; userId: string; requestId: string; now?: Date }) {
  const now = p.now ?? new Date();
  const r = (await db.marleyStandingRequest.findFirst({ where: { id: p.requestId, orgId: p.orgId, userId: p.userId } })) as Req | null;
  if (!r || r.status !== "active") return { ok: false as const, sentence: "That one isn't on a schedule." };
  await db.marleyStandingRequest.update({ where: { id: r.id }, data: { status: "stopped", nextRunAt: null, cooldownUntil: new Date(now.getTime() + COOLDOWN_DAYS * DAY) } });
  const sentence = `Done. I've stopped bringing ${ASK_INTENTS[r.intentKey as AskIntent]?.ready ?? "that"}. Ask me any time.`;
  await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "ask_stopped", text: sentence, now });
  return { ok: true as const, sentence };
}

/** Delete the questions Marley noted for this recruiter (their schedules stay). */
export async function forgetAsks(db: MarleyDb, p: { orgId: string; userId: string; now?: Date }) {
  const asks = await db.marleyAsk.findMany({ where: { orgId: p.orgId, userId: p.userId } });
  for (const a of asks) await db.marleyAsk.delete({ where: { id: a.id } });
  const sentence = `Done. I've forgotten the ${asks.length} question${asks.length === 1 ? "" : "s"} I'd noted.`;
  await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "asks_forgotten", text: sentence, now: p.now });
  return { ok: true as const, sentence };
}

// --- running schedules -------------------------------------------------------------------

export type AskAnswer = { title: string; items: { candidateId: string; name: string; detail: string }[] };
export type AnswerProducer = (p: { orgId: string; userId: string; intent: AskIntent; now: Date }) => Promise<AskAnswer>;

/** Answer due schedules (a missed run answers the latest slot once), lapse old offers, delete old asks. */
export async function runStandingRequests(db: MarleyDb, produce: AnswerProducer, now = new Date()) {
  const out = { answered: 0, lapsed: 0 };
  if (!featureOn("asks")) return out;
  const offered = await db.marleyStandingRequest.findMany({ where: { status: "offered", offeredAt: { lte: new Date(now.getTime() - OFFER_LAPSE_DAYS * DAY) } } });
  for (const o of offered) {
    await db.marleyStandingRequest.update({ where: { id: o.id }, data: { status: "lapsed", cooldownUntil: new Date(now.getTime() + COOLDOWN_DAYS * DAY) } });
    out.lapsed++;
  }
  const old = await db.marleyAsk.findMany({ where: { createdAt: { lt: new Date(now.getTime() - RETAIN_DAYS * DAY) } }, take: 1000 });
  for (const a of old) await db.marleyAsk.delete({ where: { id: a.id } });
  const due = (await db.marleyStandingRequest.findMany({ where: { status: "active", nextRunAt: { lte: now } }, take: 500 })) as (Req & { nextRunAt: Date })[];
  for (const r of due) {
    if (!isAskIntent(r.intentKey)) continue;
    const answer = await produce({ orgId: r.orgId, userId: r.userId, intent: r.intentKey, now });
    await db.marleyStandingRequest.update({ where: { id: r.id }, data: { lastRunAt: now, lastResult: json(answer), nextRunAt: nextSlot(r, now, r.timezone) } });
    out.answered++;
  }
  return out;
}

export const parseAnswer = (s: unknown) => parseJson<AskAnswer | null>(s, null);
