// One Marley pass, called from the scheduler tick (every 5 minutes; `sweep` hourly).
// Every step is behind its flag and returns at once when off. Errors are logged and never
// break the journey scheduler.
import { db } from "../db";
import { marleyOn, featureOn } from "./config";
import { defaultEffects, loadSnapshots, SNAPSHOT_LIMIT, type MarleyEffects } from "./effects";
import { releaseDueHeld, syncSuggestions } from "./service";
import { runMorningDigest } from "./digest";
import { sweepTrust } from "./trust";
import { offerForRecruiter, runStandingRequests } from "./asks";
import { detectAndOffer, lapseAutomationOffers } from "./automate";
import { getPrefs } from "./prefs";
import { prismaAnswers, prismaManualSource } from "./ports";
import type { MarleyDb } from "./store";

const DAY = 86_400_000;

export async function runMarley(now = new Date(), opts: { sweep?: boolean; orgId?: string } = {}, effects: MarleyEffects = defaultEffects) {
  const out: Record<string, unknown> = { enabled: marleyOn() };
  if (!marleyOn()) return out;
  const mdb = db as unknown as MarleyDb;
  const tzOf = async (orgId: string) => (await effects.org(orgId))?.timezone ?? "UTC";
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try { out[name] = await fn(); } catch (err) { console.error(`[marley] ${name} failed:`, (err as Error).message); out[name] = { error: true }; }
  };
  await step("held", () => releaseDueHeld(mdb, effects, now));
  if (opts.sweep || opts.orgId) {
    await step("cards", async () => {
      const snapshots = await loadSnapshots({ orgId: opts.orgId });
      // Only close cards of joiners missing from the snapshot when the snapshot is complete.
      return syncSuggestions(mdb, effects, { snapshots, now, scope: snapshots.length < SNAPSHOT_LIMIT ? { orgId: opts.orgId } : undefined });
    });
  }
  await step("digest", () => runMorningDigest(mdb, tzOf, now));
  await step("asks", () => runStandingRequests(mdb, prismaAnswers, now));
  if (!opts.sweep) return out;
  await step("trust", () => sweepTrust(mdb, now));
  if (featureOn("asks")) {
    await step("askOffers", async () => {
      const recent = await db.marleyAsk.findMany({ where: { createdAt: { gte: new Date(now.getTime() - DAY) } }, select: { orgId: true, userId: true }, take: 2000 });
      let offered = 0;
      for (const key of new Set<string>(recent.map((r) => `${r.orgId}|${r.userId}`))) {
        const [orgId, userId] = key.split("|");
        const tz = (await getPrefs(mdb, orgId, userId)).timezone ?? (await tzOf(orgId));
        if (await offerForRecruiter(mdb, { orgId, userId, timeZone: tz, now })) offered++;
      }
      return { offered };
    });
  }
  if (featureOn("automate")) {
    await step("automation", async () => {
      await lapseAutomationOffers(mdb, now);
      const recent = await db.message.findMany({
        where: { author: "recruiter", authorUserId: { not: null }, createdAt: { gte: new Date(now.getTime() - DAY) } },
        select: { authorUserId: true, candidate: { select: { orgId: true } } },
        take: 2000,
      });
      let offered = 0;
      for (const key of new Set<string>(recent.map((m) => `${m.candidate.orgId}|${m.authorUserId}`))) {
        const [orgId, userId] = key.split("|");
        const org = await effects.org(orgId);
        if (await detectAndOffer(mdb, prismaManualSource, { orgId, userId, companionName: org?.companionName ?? "Sanya", now })) offered++;
      }
      return { offered };
    });
  }
  return out;
}
