// Plain-words control of Marley. Each tool is a typed function with a description (what a
// model or a form would call when the recruiter says it) and returns the sentence Marley
// says back. Company and recruiter always come from the session, never from the input.
// Every preference change is logged and can be undone ("undo that").
import { z } from "zod";
import { listActivity } from "./activity";
import { featureOn, MAX_HOLD_SECONDS } from "./config";
import type { MarleyEffects } from "./effects";
import { fmtTime } from "./digest";
import { SUGGESTION_KINDS, isTrustEligible, TRUST_KINDS } from "./kinds";
import { getPrefs, normalisePref, setPref } from "./prefs";
import type { MarleyDb } from "./store";
import { decideSuggestion } from "./service";
import { decideTrustOffer, switchOffAutomatic } from "./trust";
import { undoLatest, offerCorrection } from "./undo";
import { ASK_INTENTS, answerAskOffer, changeStandingTime, forgetAsks, recordAsk, stopStandingRequest, type AnswerProducer, type AskIntent } from "./asks";
import { answerAutomationOffer, stopAutomation } from "./automate";

export type ToolContext = {
  db: MarleyDb;
  effects: MarleyEffects;
  orgId: string;
  userId: string;
  userName: string;
  orgTimeZone: string;
  now?: Date;
  answers?: AnswerProducer;
};

export type ToolResult = { ok: boolean; confirmation: string; data?: unknown };

type Tool<S extends z.ZodTypeAny> = { name: string; description: string; input: S; run: (ctx: ToolContext, args: z.infer<S>) => Promise<ToolResult> };
const tool = <S extends z.ZodTypeAny>(t: Tool<S>) => t;

export function durationWords(seconds: number) {
  if (seconds === 0) return "no hold";
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? "" : "s"}`;
  return `${seconds} seconds`;
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const off = (what: string): ToolResult => ({ ok: false, confirmation: `${what} isn't switched on in this workspace.` });

export const MARLEY_TOOLS = [
  tool({
    name: "set_morning_card_time",
    description: "Change the local time of the recruiter's morning card (non-urgent things Marley saved up), e.g. 'send my morning card at 8:30'. Time as HH:MM, 24-hour; rounded to a quarter hour.",
    input: z.object({ time: z.string() }),
    async run(ctx, { time }) {
      const before = (await getPrefs(ctx.db, ctx.orgId, ctx.userId)).digest_time;
      const after = normalisePref("digest_time", time);
      if (!after) return { ok: false, confirmation: "I didn't catch the time. Try something like 8:30 or 14:00." };
      const confirmation = `Done. Your morning card will come at ${fmtTime(after)} on working days (it was ${fmtTime(before)}).`;
      const r = await setPref(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, actorUserId: ctx.userId, key: "digest_time", value: after, sentence: confirmation, now: ctx.now });
      return r.ok ? { ok: true, confirmation } : { ok: false, confirmation: r.error };
    },
  }),
  tool({
    name: "set_morning_card",
    description: "Turn the morning card on or off. On: non-urgent things wait for the morning card and only urgent ones interrupt. Off: everything comes as it happens.",
    input: z.object({ on: z.boolean() }),
    async run(ctx, { on }) {
      const confirmation = on
        ? "Done. I'll keep non-urgent things for your morning card and only interrupt you for urgent ones."
        : "Done. I'll bring everything to you as it comes, not just urgent things.";
      await setPref(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, actorUserId: ctx.userId, key: "batch_low_urgency", value: on, sentence: confirmation, now: ctx.now });
      return { ok: true, confirmation };
    },
  }),
  tool({
    name: "set_time_zone",
    description: "Set the recruiter's own time zone (IANA name such as Asia/Kolkata) for the morning card and times in Marley's sentences. Use null to go back to the workspace's.",
    input: z.object({ timeZone: z.string().nullable() }),
    async run(ctx, { timeZone }) {
      const before = (await getPrefs(ctx.db, ctx.orgId, ctx.userId)).timezone ?? ctx.orgTimeZone;
      if (timeZone !== null && normalisePref("timezone", timeZone) === null) return { ok: false, confirmation: `I don't know the time zone "${timeZone}". Try a name like Asia/Singapore.` };
      const confirmation = `Done. I'll use ${timeZone ?? `the workspace's time zone (${ctx.orgTimeZone})`} for your morning card and times (it was ${before}).`;
      await setPref(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, actorUserId: ctx.userId, key: "timezone", value: timeZone, sentence: confirmation, now: ctx.now });
      return { ok: true, confirmation };
    },
  }),
  tool({
    name: "set_hold_window",
    description: `How long Marley holds a candidate-facing message after the recruiter's yes, so they can say "undo that". Seconds, 0 to ${MAX_HOLD_SECONDS} (e.g. 'hold my messages for 2 minutes' = 120).`,
    input: z.object({ seconds: z.number().int() }),
    async run(ctx, { seconds }) {
      if (!featureOn("undo")) return off("Undo");
      if (normalisePref("hold_seconds", seconds) === null) return { ok: false, confirmation: `I can hold messages for up to ${MAX_HOLD_SECONDS / 60} minutes.` };
      const before = (await getPrefs(ctx.db, ctx.orgId, ctx.userId)).hold_seconds;
      const confirmation = seconds === 0
        ? `Done. Messages will go as soon as you say yes, so there won't be time to undo them (it was ${durationWords(before)}).`
        : `Done. I'll hold your candidates' messages for ${durationWords(seconds)} before sending, so you can say "undo that" (it was ${durationWords(before)}).`;
      await setPref(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, actorUserId: ctx.userId, key: "hold_seconds", value: seconds, sentence: confirmation, now: ctx.now });
      return { ok: true, confirmation };
    },
  }),
  tool({
    name: "set_automatic",
    description: `Let Marley do one kind of low-risk step on its own, or go back to asking first. Only ${TRUST_KINDS.join(", ")}; offers, money, terms, outcomes and arrival confirmation always need the recruiter's yes.`,
    input: z.object({ kind: z.string(), on: z.boolean() }),
    async run(ctx, { kind, on }) {
      if (!on) {
        const r = await switchOffAutomatic(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, kind, now: ctx.now });
        return { ok: r.ok, confirmation: r.sentence };
      }
      if (!featureOn("trust")) return off("Doing steps on its own");
      if (!isTrustEligible(kind)) return { ok: false, confirmation: "That always needs your yes, so I'll keep asking you first." };
      const prefs = await getPrefs(ctx.db, ctx.orgId, ctx.userId);
      const label = SUGGESTION_KINDS[kind].label;
      if (prefs.auto_kinds.includes(kind)) return { ok: true, confirmation: `I already do ${label} on my own.` };
      const confirmation = `Done. I'll ${SUGGESTION_KINDS[kind].verb} on my own from now on. Say "stop doing ${label} on your own" any time.`;
      await setPref(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, actorUserId: ctx.userId, key: "auto_kinds", value: [...prefs.auto_kinds, kind], sentence: confirmation, now: ctx.now });
      return { ok: true, confirmation };
    },
  }),
  tool({
    name: "answer_trust_offer",
    description: "Answer Marley's offer to do a kind of step on its own (yes or no).",
    input: z.object({ offerId: z.string(), accept: z.boolean() }),
    async run(ctx, a) {
      const r = await decideTrustOffer(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, offerId: a.offerId, accept: a.accept, now: ctx.now });
      return { ok: r.ok, confirmation: r.sentence };
    },
  }),
  tool({
    name: "answer_card",
    description: "Say yes or no to one of Marley's cards. A correction card needs the correction text.",
    input: z.object({ cardId: z.string(), accept: z.boolean(), correctionText: z.string().optional() }),
    async run(ctx, a) {
      const r = await decideSuggestion(ctx.db, ctx.effects, { orgId: ctx.orgId, actor: { userId: ctx.userId, name: ctx.userName }, suggestionId: a.cardId, accept: a.accept, body: a.correctionText, now: ctx.now });
      return r.ok ? { ok: true, confirmation: r.sentence, data: { status: r.status } } : { ok: false, confirmation: r.error };
    },
  }),
  tool({
    name: "ask_marley",
    description: `Answer one of the questions Marley knows: ${Object.keys(ASK_INTENTS).join(", ")}. Marley notes the question (for this recruiter only) to notice habits.`,
    input: z.object({ question: z.string() }),
    async run(ctx, { question }) {
      if (!(question in ASK_INTENTS)) return { ok: false, confirmation: "I can't answer that one yet." };
      await recordAsk(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, intent: question, now: ctx.now });
      if (!ctx.answers) return { ok: true, confirmation: "Noted." };
      const answer = await ctx.answers({ orgId: ctx.orgId, userId: ctx.userId, intent: question as AskIntent, now: ctx.now ?? new Date() });
      const n = answer.items.length;
      return { ok: true, confirmation: n ? `${n} joiner${n === 1 ? "" : "s"}.` : "Nobody right now.", data: answer };
    },
  }),
  tool({
    name: "answer_schedule_offer",
    description: "Answer Marley's offer to have a recurring question's answer ready on a schedule: yes, no, or yes at another time/day (time HH:MM, day e.g. 'tuesday').",
    input: z.object({ requestId: z.string(), accept: z.boolean(), time: z.string().optional(), day: z.enum(DAYS).optional() }),
    async run(ctx, a) {
      if (!featureOn("asks")) return off("Scheduled answers");
      const time = a.time ? normalisePref("digest_time", a.time) ?? undefined : undefined;
      const r = await answerAskOffer(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, requestId: a.requestId, accept: a.accept, time, weekday: a.day ? DAYS.indexOf(a.day) : undefined, now: ctx.now });
      return { ok: r.ok, confirmation: r.sentence };
    },
  }),
  tool({
    name: "change_schedule",
    description: "Change when a scheduled answer arrives: a new time (HH:MM), a day of the week, or every working day.",
    input: z.object({ requestId: z.string(), time: z.string().optional(), day: z.enum(DAYS).optional(), everyWorkingDay: z.boolean().optional() }),
    async run(ctx, a) {
      if (!featureOn("asks")) return off("Scheduled answers");
      const time = a.time ? normalisePref("digest_time", a.time) ?? undefined : undefined;
      const r = await changeStandingTime(ctx.db, {
        orgId: ctx.orgId, userId: ctx.userId, requestId: a.requestId, time, weekday: a.day ? DAYS.indexOf(a.day) : undefined,
        cadence: a.everyWorkingDay ? "weekdays" : a.day ? "weekly" : undefined, now: ctx.now,
      });
      return { ok: r.ok, confirmation: r.sentence };
    },
  }),
  tool({
    name: "stop_schedule",
    description: "Stop a scheduled answer.",
    input: z.object({ requestId: z.string() }),
    async run(ctx, a) {
      const r = await stopStandingRequest(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, requestId: a.requestId, now: ctx.now });
      return { ok: r.ok, confirmation: r.sentence };
    },
  }),
  tool({
    name: "set_question_suggestions",
    description: "Stop or restart Marley noticing the recruiter's recurring questions and suggesting a schedule.",
    input: z.object({ on: z.boolean() }),
    async run(ctx, { on }) {
      const confirmation = on ? "Done. I'll notice questions you ask regularly and offer to have the answer ready." : "Done. I'll stop noticing your questions and won't suggest schedules.";
      await setPref(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, actorUserId: ctx.userId, key: "ask_suggestions", value: on, sentence: confirmation, now: ctx.now });
      return { ok: true, confirmation };
    },
  }),
  tool({
    name: "forget_my_questions",
    description: "Delete the questions Marley noted for this recruiter.",
    input: z.object({}),
    async run(ctx) {
      const r = await forgetAsks(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, now: ctx.now });
      return { ok: r.ok, confirmation: r.sentence };
    },
  }),
  tool({
    name: "set_automation_offers",
    description: "Change when Marley offers to automate repeated manual messages: on/off, how many joiners first (3-50), over how many days (7-30).",
    input: z.object({ on: z.boolean().optional(), minOccurrences: z.number().int().optional(), windowDays: z.number().int().optional() }),
    async run(ctx, a) {
      const parts: string[] = [];
      if (a.minOccurrences !== undefined && normalisePref("automation_min_occurrences", a.minOccurrences) === null) return { ok: false, confirmation: "Pick a number of joiners between 3 and 50." };
      if (a.windowDays !== undefined && normalisePref("automation_window_days", a.windowDays) === null) return { ok: false, confirmation: "Pick a period between 7 and 30 days." };
      const prefs = await getPrefs(ctx.db, ctx.orgId, ctx.userId);
      const n = a.minOccurrences ?? prefs.automation_min_occurrences, w = a.windowDays ?? prefs.automation_window_days;
      if (a.on === false) parts.push("Done. I won't suggest automating your manual messages.");
      else parts.push(`Done. I'll only suggest one after you've sent the same kind of message to ${n} joiners within ${w} days.`);
      const confirmation = parts.join(" ");
      if (a.on !== undefined) await setPref(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, actorUserId: ctx.userId, key: "automation_offers", value: a.on, sentence: confirmation, now: ctx.now });
      if (a.minOccurrences !== undefined) await setPref(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, actorUserId: ctx.userId, key: "automation_min_occurrences", value: a.minOccurrences, sentence: confirmation, now: ctx.now });
      if (a.windowDays !== undefined) await setPref(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, actorUserId: ctx.userId, key: "automation_window_days", value: a.windowDays, sentence: confirmation, now: ctx.now });
      return { ok: true, confirmation };
    },
  }),
  tool({
    name: "answer_automation_offer",
    description: "Answer Marley's offer to make a repeated manual message part of the recruiter's joiners' journey (optionally with edited text).",
    input: z.object({ offerId: z.string(), accept: z.boolean(), text: z.string().optional() }),
    async run(ctx, a) {
      const r = await answerAutomationOffer(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, offerId: a.offerId, accept: a.accept, body: a.text, now: ctx.now });
      return { ok: r.ok, confirmation: r.sentence };
    },
  }),
  tool({
    name: "stop_automation",
    description: "Take a message Marley added to the recruiter's joiners' journeys back out.",
    input: z.object({ offerId: z.string() }),
    async run(ctx, a) {
      const r = await stopAutomation(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, offerId: a.offerId, now: ctx.now });
      return { ok: r.ok, confirmation: r.sentence };
    },
  }),
  tool({
    name: "undo_last_action",
    description: `"Undo that": undo the recruiter's most recent Marley step that can be undone. A message already sent can't be recalled; Marley says so and offers a correction.`,
    input: z.object({ offerCorrection: z.boolean().optional() }),
    async run(ctx, a) {
      const tz = (await getPrefs(ctx.db, ctx.orgId, ctx.userId)).timezone ?? ctx.orgTimeZone;
      const r = await undoLatest(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, timezone: tz, now: ctx.now });
      if (r.followUp && a.offerCorrection) await offerCorrection(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, ...r.followUp, now: ctx.now });
      return { ok: r.ok, confirmation: r.sentence, data: r };
    },
  }),
  tool({
    name: "show_activity_log",
    description: "What Marley and Sanya did for this recruiter, newest first, in plain words.",
    input: z.object({ limit: z.number().int().min(1).max(100).optional() }),
    async run(ctx, a) {
      const rows = await listActivity(ctx.db, { orgId: ctx.orgId, userId: ctx.userId, limit: a.limit ?? 20 });
      return { ok: true, confirmation: rows.length ? rows.map((r: { text: string }) => r.text).join("\n") : "Nothing yet.", data: rows };
    },
  }),
];

export type MarleyToolName = (typeof MARLEY_TOOLS)[number]["name"];

/** Validate the input against the tool's schema and run it. */
export async function runMarleyTool(ctx: ToolContext, name: string, args: unknown): Promise<ToolResult> {
  const t = MARLEY_TOOLS.find((x) => x.name === name);
  if (!t) return { ok: false, confirmation: "I can't do that yet." };
  const parsed = t.input.safeParse(args ?? {});
  if (!parsed.success) return { ok: false, confirmation: "I didn't quite get that. Could you say it another way?" };
  return (t.run as (c: ToolContext, a: unknown) => Promise<ToolResult>)(ctx, parsed.data);
}
