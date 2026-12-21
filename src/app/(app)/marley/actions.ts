"use server";
// Server actions for the Marley feed. Workspace and recruiter always come from the session.
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { marleyOn } from "@/lib/marley/config";
import { defaultEffects } from "@/lib/marley/effects";
import { prismaAnswers } from "@/lib/marley/ports";
import { runMarley } from "@/lib/marley/run";
import type { MarleyDb } from "@/lib/marley/store";
import { runMarleyTool, type ToolContext } from "@/lib/marley/tools";
import { offerCorrection, undoActivity, recruiterTimeZone } from "@/lib/marley/undo";

const mdb = db as unknown as MarleyDb;
const str = (f: FormData | undefined, k: string) => String(f?.get(k) ?? "").trim();

async function ctx(): Promise<ToolContext> {
  if (!marleyOn()) notFound();
  const user = await requireUser();
  return { db: mdb, effects: defaultEffects, orgId: user.orgId, userId: user.id, userName: user.name, orgTimeZone: user.org.timezone, answers: prismaAnswers };
}

function back(said: string, extra: Record<string, string> = {}): never {
  revalidatePath("/marley");
  const q = new URLSearchParams({ said, ...extra });
  redirect(`/marley?${q.toString()}`);
  throw new Error("redirect"); // redirect() throws; this line only satisfies the return type
}

async function tool(name: string, args: unknown) {
  const r = await runMarleyTool(await ctx(), name, args);
  back(r.confirmation);
}

export async function decideCard(cardId: string, accept: boolean, f?: FormData) {
  await tool("answer_card", { cardId, accept, correctionText: str(f, "correction") || undefined });
}

export async function refreshCards() {
  const c = await ctx();
  await runMarley(new Date(), { orgId: c.orgId });
  back("I've looked again at your joiners.");
}

export async function answerTrust(offerId: string, accept: boolean) {
  await tool("answer_trust_offer", { offerId, accept });
}

export async function answerSchedule(requestId: string, accept: boolean) {
  await tool("answer_schedule_offer", { requestId, accept });
}

export async function stopSchedule(requestId: string) {
  await tool("stop_schedule", { requestId });
}

export async function answerAutomation(offerId: string, accept: boolean, f?: FormData) {
  await tool("answer_automation_offer", { offerId, accept, text: str(f, "text") || undefined });
}

export async function stopAutomationAction(offerId: string) {
  await tool("stop_automation", { offerId });
}

export async function undoLatestAction() {
  await tool("undo_last_action", { offerCorrection: true });
}

export async function undoEntry(activityId: string) {
  const c = await ctx();
  const tz = await recruiterTimeZone(mdb, c.orgId, c.userId, c.orgTimeZone);
  const r = await undoActivity(mdb, { orgId: c.orgId, userId: c.userId, activityId, timezone: tz });
  if (r.followUp) await offerCorrection(mdb, { orgId: c.orgId, userId: c.userId, ...r.followUp });
  back(r.followUp ? `${r.sentence} I've put a correction card in your feed.` : r.sentence);
}

export async function askMarley(intent: string) {
  const c = await ctx();
  await runMarleyTool({ ...c, answers: undefined }, "ask_marley", { question: intent });
  back("", { answer: intent });
}

/** One preference form: the field names match the tools' inputs. */
export async function savePreference(name: string, f: FormData) {
  const v = (k: string) => str(f, k);
  switch (name) {
    case "set_morning_card_time": return tool(name, { time: v("time") });
    case "set_morning_card": return tool(name, { on: v("on") === "on" });
    case "set_time_zone": return tool(name, { timeZone: v("timeZone") || null });
    case "set_hold_window": return tool(name, { seconds: Number(v("seconds")) });
    case "set_automatic": return tool(name, { kind: v("kind"), on: v("on") === "on" });
    case "set_question_suggestions": return tool(name, { on: v("on") === "on" });
    case "set_automation_offers": return tool(name, { on: v("on") === "on" });
    default: back("I can't change that yet.");
  }
}
