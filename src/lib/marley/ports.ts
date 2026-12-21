// Marley's connections to the rest of the app (Prisma, the scheduler). Thin; the logic
// they serve is in the other files and is tested with fakes.
import { db } from "../db";
import { addDays, daysBetween, fmtDate, startOfDayUTC } from "../dates";
import { rebuildSchedule } from "../engine/schedule";
import { CONCERN_CATEGORIES, type ConcernCategory } from "../constants";
import type { AnswerProducer, AskAnswer } from "./asks";
import { ASK_INTENTS } from "./asks";
import type { JourneyPort, ManualSource } from "./automate";
import { automateDeps, pointWords } from "./automate";
import { isOpenItem } from "./facts";

export const prismaJourney: JourneyPort = {
  async addPersonalStep(p) {
    const user = await db.user.findFirst({ where: { id: p.userId, orgId: p.orgId }, select: { name: true } });
    const campaigns = await db.campaign.findMany({ where: { orgId: p.orgId }, include: { steps: { select: { position: true } } } });
    for (const c of campaigns) {
      await db.campaignStep.create({
        data: {
          campaignId: c.id, key: p.key, name: `Personal message for ${user?.name ?? "a recruiter"}'s joiners (set up by Marley)`,
          objective: `Sent ${pointWords(p.anchor, p.offset)}, only to joiners whose recruiter is ${user?.name ?? "the recruiter who set it up"}.`,
          anchor: p.anchor, offset: p.offset, kind: "message", optional: false, subject: "A note before you join", body: p.body,
          position: Math.max(0, ...c.steps.map((s) => s.position)) + 1, ownerUserId: p.userId,
        },
      });
    }
    await replan(p.orgId, p.userId);
    return { steps: campaigns.length };
  },
  async removePersonalStep(p) {
    const steps = await db.campaignStep.findMany({ where: { key: p.key, campaign: { orgId: p.orgId } }, select: { id: true, ownerUserId: true } });
    await db.scheduledMessage.updateMany({ where: { stepKey: p.key, status: "scheduled", candidate: { orgId: p.orgId } }, data: { status: "cancelled", statusReason: "Personal step removed" } });
    for (const s of steps) await db.campaignStep.delete({ where: { id: s.id } });
    return { steps: steps.length };
  },
};

async function replan(orgId: string, userId: string) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId } });
  const joiners = await db.candidate.findMany({ where: { orgId, recruiterId: userId, status: "pre_joining" } });
  for (const c of joiners) await rebuildSchedule(c, org);
}

automateDeps.journey = prismaJourney;

export const prismaManualSource: ManualSource = {
  async messages({ orgId, userId, since }) {
    const rows = await db.message.findMany({
      where: { author: "recruiter", direction: "outbound", authorUserId: userId, createdAt: { gte: since }, candidate: { orgId } },
      include: { candidate: { select: { firstName: true, joiningDate: true, offerAcceptedAt: true } } },
      take: 2000,
    });
    return rows.map((m) => ({ candidateId: m.candidateId, firstName: m.candidate.firstName, body: m.body, sentAt: m.createdAt, joiningDate: m.candidate.joiningDate, offerAcceptedAt: m.candidate.offerAcceptedAt }));
  },
  async joiners({ orgId, userId }) {
    const rows = await db.candidate.findMany({ where: { orgId, recruiterId: userId }, select: { id: true, joiningDate: true, offerAcceptedAt: true }, take: 2000 });
    return rows.map((c) => ({ candidateId: c.id, joiningDate: c.joiningDate, offerAcceptedAt: c.offerAcceptedAt }));
  },
};

/** Answers to the questions Marley can be asked: the recruiter's own pre-joining candidates. */
export const prismaAnswers: AnswerProducer = async ({ orgId, userId, intent, now }) => {
  const today = startOfDayUTC(now);
  const base = { orgId, recruiterId: userId, status: "pre_joining" };
  const title = ASK_INTENTS[intent].question;
  const name = (c: { firstName: string; lastName: string }) => `${c.firstName} ${c.lastName}`.trim();
  const joins = (d: Date) => { const n = daysBetween(now, d); return n <= 0 ? "joins today" : `joins ${fmtDate(d, { weekday: "short", month: "short", day: "numeric", year: undefined })} (in ${n} day${n === 1 ? "" : "s"})`; };
  let items: AskAnswer["items"] = [];
  if (intent === "joining_this_week") {
    const rows = await db.candidate.findMany({ where: { ...base, joiningDate: { gte: today, lt: addDays(today, 7) } }, orderBy: { joiningDate: "asc" } });
    items = rows.map((c) => ({ candidateId: c.id, name: name(c), detail: `${joins(c.joiningDate)}${c.lastConfirmedAt ? " · confirmed" : " · not confirmed yet"}` }));
  } else if (intent === "unconfirmed") {
    const rows = await db.candidate.findMany({ where: { ...base, lastConfirmedAt: null }, orderBy: { joiningDate: "asc" } });
    items = rows.map((c) => ({ candidateId: c.id, name: name(c), detail: joins(c.joiningDate) }));
  } else if (intent === "documents_outstanding") {
    const rows = await db.candidate.findMany({ where: base, include: { checklist: { where: { required: true } } }, orderBy: { joiningDate: "asc" } });
    items = rows
      .map((c) => ({ c, open: c.checklist.filter(isOpenItem) }))
      .filter((x) => x.open.length)
      .map(({ c, open }) => ({ candidateId: c.id, name: name(c), detail: `${open.length} open: ${open.slice(0, 3).map((i) => i.title).join(", ")}${open.length > 3 ? "…" : ""} · ${joins(c.joiningDate)}` }));
  } else if (intent === "needs_attention") {
    const rows = await db.candidate.findMany({ where: { ...base, readiness: { not: "on_track" } }, orderBy: { joiningDate: "asc" } });
    items = rows.map((c) => ({ candidateId: c.id, name: name(c), detail: `${c.readiness === "intervention_required" ? "Intervention required" : "Needs attention"} · ${joins(c.joiningDate)}` }));
  } else if (intent === "open_concerns") {
    const rows = await db.concern.findMany({ where: { orgId, status: "open", candidate: { recruiterId: userId, status: "pre_joining" } }, include: { candidate: true }, orderBy: { createdAt: "asc" } });
    items = rows.map((k) => ({ candidateId: k.candidateId, name: name(k.candidate), detail: `${CONCERN_CATEGORIES[k.category as ConcernCategory]?.label ?? k.category} (${k.severity})` }));
  }
  return { title, items: items.slice(0, 50) };
};
