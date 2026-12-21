// Marley's trust dial. After a run of yeses on one kind of low-risk step (default 10 in a
// row within 30 days, per recruiter), Marley offers once to do that kind on its own. Only
// the recruiter's yes on the offer switches it on; a no, or switching it off later, resets
// the streak and Marley doesn't ask again for 30 days. Offers, money and terms, outcomes and
// arrival confirmation are never eligible (kinds.ts).
import { logActivity } from "./activity";
import { featureOn, trustConfig, type TrustConfig } from "./config";
import { isTrustEligible, SUGGESTION_KINDS, TRUST_KINDS, type TrustKind } from "./kinds";
import { getPrefs, setPref } from "./prefs";
import type { MarleyDb } from "./store";

const DAY = 86_400_000;

/** A decided card: yes unless the recruiter said no. "undone" (yes, then undo) breaks the run without a cooldown. */
const YES = new Set(["accepted", "held", "done", "failed", "blocked"]);
const BREAKS = new Set(["declined", "undone"]);

/** Yeses in a row, newest first, up to the first no or undo. */
export function streakOf(statuses: string[]) {
  let n = 0;
  for (const s of statuses) {
    if (BREAKS.has(s)) break;
    if (YES.has(s)) n++;
  }
  return n;
}

export function offerMessage(kind: TrustKind, streak: number) {
  const k = SUGGESTION_KINDS[kind];
  return `You've said yes to the last ${streak} ${k.label} I suggested. Want me to ${k.verb} on my own from now on? Every one still shows in your log, and you can switch it back any time.`;
}

/** Look at one recruiter's decisions on one kind and make an offer if the run is long enough. */
export async function evaluateTrust(db: MarleyDb, p: { orgId: string; userId: string; kind: string; now?: Date; config?: TrustConfig }) {
  const now = p.now ?? new Date();
  const cfg = p.config ?? trustConfig();
  if (!featureOn("trust") || !isTrustEligible(p.kind)) return { offered: false, reason: "not_eligible" as const };
  const prefs = await getPrefs(db, p.orgId, p.userId);
  if (prefs.auto_kinds.includes(p.kind)) return { offered: false, reason: "already_on" as const };
  const offers = await db.marleyTrustOffer.findMany({ where: { orgId: p.orgId, userId: p.userId, kind: p.kind }, orderBy: { createdAt: "desc" } });
  if (offers.some((o: { status: string }) => o.status === "open")) return { offered: false, reason: "open_offer" as const };
  const lastNo = offers.find((o: { status: string }) => o.status === "declined" || o.status === "switched_off");
  const lastNoAt: Date | null = lastNo ? lastNo.decidedAt ?? lastNo.createdAt : null;
  if (lastNoAt && now.getTime() - lastNoAt.getTime() < cfg.cooldownDays * DAY) return { offered: false, reason: "cooldown" as const };
  const since = new Date(Math.max(now.getTime() - cfg.windowDays * DAY, lastNoAt?.getTime() ?? 0));
  const decisions = await db.marleySuggestion.findMany({
    where: { orgId: p.orgId, decidedBy: p.userId, kind: p.kind, auto: false, decidedAt: { gte: since } },
    orderBy: { decidedAt: "desc" },
    take: 200,
  });
  const streak = streakOf(decisions.map((d: { status: string }) => d.status));
  if (streak < cfg.streakLength) return { offered: false, reason: "short_streak" as const, streak };
  const offer = await db.marleyTrustOffer.create({
    data: { orgId: p.orgId, userId: p.userId, kind: p.kind, status: "open", streak, message: offerMessage(p.kind, streak), createdAt: now },
  });
  await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "trust_offered", text: offer.message, detail: { offerId: offer.id, kind: p.kind, streak }, now });
  return { offered: true as const, offerId: offer.id as string, streak };
}

/** Evaluate every recruiter and eligible kind with a decision in the window. */
export async function sweepTrust(db: MarleyDb, now = new Date(), config = trustConfig()) {
  if (!featureOn("trust")) return { offered: 0 };
  const rows = await db.marleySuggestion.findMany({
    where: { kind: { in: TRUST_KINDS }, auto: false, decidedAt: { gte: new Date(now.getTime() - config.windowDays * DAY) } },
    select: { orgId: true, decidedBy: true, kind: true },
    take: 5000,
  });
  const seen = new Set<string>();
  let offered = 0;
  for (const r of rows as { orgId: string; decidedBy: string | null; kind: string }[]) {
    if (!r.decidedBy) continue;
    const key = `${r.orgId}|${r.decidedBy}|${r.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const res = await evaluateTrust(db, { orgId: r.orgId, userId: r.decidedBy, kind: r.kind, now, config });
    if (res.offered) offered++;
  }
  return { offered };
}

/** The recruiter's answer to an offer. Only the offer's own recruiter can answer it. */
export async function decideTrustOffer(db: MarleyDb, p: { orgId: string; userId: string; offerId: string; accept: boolean; now?: Date }) {
  const now = p.now ?? new Date();
  if (!featureOn("trust")) return { ok: false as const, sentence: "The trust dial isn't switched on." };
  const offer = await db.marleyTrustOffer.findFirst({ where: { id: p.offerId, orgId: p.orgId, userId: p.userId } });
  if (!offer || offer.status !== "open") return { ok: false as const, sentence: "That offer isn't open any more." };
  const kind = offer.kind as string;
  if (!isTrustEligible(kind)) {
    await db.marleyTrustOffer.update({ where: { id: offer.id }, data: { status: "withdrawn", decidedAt: now } });
    return { ok: false as const, sentence: "That kind of step always needs your yes, so I've withdrawn the offer." };
  }
  const label = SUGGESTION_KINDS[kind].label;
  if (!p.accept) {
    await db.marleyTrustOffer.update({ where: { id: offer.id }, data: { status: "declined", decidedAt: now } });
    const sentence = `No problem. I'll keep asking you about ${label}, and I won't offer this again for 30 days.`;
    await logActivity(db, { orgId: p.orgId, userId: p.userId, kind: "trust_declined", text: sentence, detail: { offerId: offer.id, kind }, now });
    return { ok: true as const, sentence };
  }
  const claimed = await db.marleyTrustOffer.updateMany({ where: { id: offer.id, status: "open" }, data: { status: "accepted", decidedAt: now } });
  if (claimed.count !== 1) return { ok: false as const, sentence: "That offer isn't open any more." };
  const prefs = await getPrefs(db, p.orgId, p.userId);
  const sentence = `Done. I'll ${SUGGESTION_KINDS[kind].verb} on my own from now on. Say "stop doing ${label} on your own" any time.`;
  await setPref(db, { orgId: p.orgId, userId: p.userId, actorUserId: p.userId, key: "auto_kinds", value: [...prefs.auto_kinds, kind], sentence, now });
  return { ok: true as const, sentence };
}

/** Switch a kind back to asking first. Works even with the dial off (it only makes Marley ask more). Counts as a no. */
export async function switchOffAutomatic(db: MarleyDb, p: { orgId: string; userId: string; kind: string; now?: Date }) {
  const now = p.now ?? new Date();
  if (!isTrustEligible(p.kind)) return { ok: false as const, sentence: "That kind of step always waits for your yes already." };
  const prefs = await getPrefs(db, p.orgId, p.userId);
  const label = SUGGESTION_KINDS[p.kind].label;
  if (!prefs.auto_kinds.includes(p.kind)) return { ok: true as const, sentence: `I already ask you before ${label}.` };
  const sentence = `Done. I'll ask you before ${label} again.`;
  await setPref(db, { orgId: p.orgId, userId: p.userId, actorUserId: p.userId, key: "auto_kinds", value: prefs.auto_kinds.filter((k) => k !== p.kind), sentence, now });
  const accepted = await db.marleyTrustOffer.findFirst({ where: { orgId: p.orgId, userId: p.userId, kind: p.kind, status: "accepted" }, orderBy: { createdAt: "desc" } });
  if (accepted) await db.marleyTrustOffer.update({ where: { id: accepted.id }, data: { status: "switched_off", decidedAt: now } });
  else await db.marleyTrustOffer.create({ data: { orgId: p.orgId, userId: p.userId, kind: p.kind, status: "switched_off", streak: 0, message: sentence, createdAt: now, decidedAt: now } });
  await db.marleyTrustOffer.updateMany({ where: { orgId: p.orgId, userId: p.userId, kind: p.kind, status: "open" }, data: { status: "withdrawn", decidedAt: now } });
  return { ok: true as const, sentence };
}

export async function listOpenTrustOffers(db: MarleyDb, orgId: string, userId: string) {
  if (!featureOn("trust")) return [];
  return db.marleyTrustOffer.findMany({ where: { orgId, userId, status: "open" }, orderBy: { createdAt: "desc" } });
}

export { TRUST_KINDS };
