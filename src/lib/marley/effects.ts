// What a Marley card actually does in Joining Assurance, using the app's existing engine
// (deliverToCandidate, setCandidateStatus, changeJoiningDate, resolveConcern). Kept apart
// from service.ts so the service can be tested with fakes.
import { db } from "../db";
import { fmtDate, isQuietHour } from "../dates";
import { changeJoiningDate, resolveConcern, setCandidateStatus } from "../engine/actions";
import { deliverToCandidate } from "../engine/outbound";
import { portalUrl } from "../engine/template";
import { logEvent } from "../events";
import { isOpenItem, type CandidateSnapshot } from "./facts";
import { isSuggestionKind } from "./kinds";
import { maskRecipient } from "./activity";
import { messageFor, passesOutputCheck } from "./messages";
import { parseJson } from "./store";

export type SuggestionRow = {
  id: string; orgId: string; candidateId: string; recruiterId: string | null; kind: string; status: string;
  urgency: string; facts: string; params: string; createdAt: Date; decidedBy: string | null;
};

export type ExecResult =
  | { ok: true; text: string; sent?: { channel: string; toMasked: string; body: string; messageId: string; delivery: string } }
  | { ok: false; reason: string };

export type MarleyEffects = {
  /** Run the step behind an accepted card. */
  execute(s: SuggestionRow, actor: { userId: string; name: string }, now: Date): Promise<ExecResult>;
  /** Is the candidate still someone Sanya may message, and is it quiet hours for the workspace? */
  sendState(candidateId: string, now: Date): Promise<{ canSend: boolean; reason?: string; quiet: boolean }>;
  /** Workspace time zone and companion name. */
  org(orgId: string): Promise<{ timezone: string; companionName: string; name: string } | null>;
};

export const defaultEffects: MarleyEffects = {
  async org(orgId) {
    return db.organization.findUnique({ where: { id: orgId }, select: { timezone: true, companionName: true, name: true } });
  },

  async sendState(candidateId, now) {
    const c = await db.candidate.findUnique({ where: { id: candidateId }, include: { org: true } });
    if (!c) return { canSend: false, reason: "the joiner is no longer in the workspace", quiet: false };
    const quiet = isQuietHour(now, c.org.timezone, c.org.quietHoursStart, c.org.quietHoursEnd);
    if (c.status !== "pre_joining") return { canSend: false, reason: `the joiner's status is now ${c.status.replace(/_/g, " ")}`, quiet };
    if (c.optedOut) return { canSend: false, reason: "the joiner opted out of messages", quiet };
    return { canSend: true, quiet };
  },

  async execute(s, actor, now) {
    const c = await db.candidate.findFirst({
      where: { id: s.candidateId, orgId: s.orgId },
      include: { org: true, recruiter: { select: { name: true } }, checklist: { where: { required: true }, orderBy: { position: "asc" } } },
    });
    if (!c) return { ok: false, reason: "the joiner is no longer in the workspace" };
    if (!isSuggestionKind(s.kind)) return { ok: false, reason: "unknown step" };
    const params = parseJson<Record<string, unknown>>(s.params, {});
    const actorName = actor.name || "Marley";

    if (s.kind === "confirm_arrival") {
      if (c.status !== "pre_joining") return { ok: false, reason: "the joiner is no longer pre-joining" };
      await setCandidateStatus(c, "joined", { actor: actorName, reason: "Arrival confirmed by recruiter (Marley)" });
      return { ok: true, text: `${c.firstName} is marked joined.` };
    }
    if (s.kind === "date_change_review") {
      const date = typeof params.requestedDate === "string" ? new Date(params.requestedDate) : null;
      if (!date || Number.isNaN(date.getTime())) return { ok: false, reason: "no requested date" };
      if (c.status !== "pre_joining") return { ok: false, reason: "the joiner is no longer pre-joining" };
      await changeJoiningDate(c, c.org, date, { actor: actorName, notify: !c.optedOut, reason: "Approved through Marley" });
      if (typeof params.concernId === "string") await resolveConcern(params.concernId, "New joining date approved", actorName).catch(() => null);
      return { ok: true, text: `${c.firstName}'s joining date moved to ${fmtDate(date)}.` };
    }

    if (c.status !== "pre_joining") return { ok: false, reason: "the joiner is no longer pre-joining" };
    if (c.optedOut) return { ok: false, reason: "the joiner opted out of messages" };

    let subject: string, body: string, author: "ai" | "recruiter" = "ai";
    if (s.kind === "correction") {
      body = String(params.body ?? "").trim();
      if (!body) return { ok: false, reason: "the correction has no text" };
      subject = `A correction from ${actorName}`;
      author = "recruiter";
    } else {
      const m = messageFor(s.kind, {
        firstName: c.firstName, companionName: c.org.companionName, orgName: c.org.name, recruiterName: c.recruiter?.name ?? null,
        portalLink: portalUrl(c.portalToken),
        joiningDateText: fmtDate(c.joiningDate, { weekday: "long", month: "long", day: "numeric", year: undefined }),
        openItems: c.checklist.filter(isOpenItem).map((i) => i.title),
      });
      if (!m) return { ok: false, reason: "nothing to send" };
      if (s.kind === "doc_reminder" && !c.checklist.some(isOpenItem)) return { ok: false, reason: "everything is already done" };
      ({ subject, body } = m);
    }
    if (author === "ai" && !passesOutputCheck(body)) return { ok: false, reason: "the message didn't pass the output check" };
    const { message, result } = await deliverToCandidate({ candidate: c, org: c.org, body, subject, author, authorName: author === "recruiter" ? actorName : undefined });
    await logEvent(c.id, "marley", `Marley: ${subject}${result.delivery === "failed" ? ` (failed: ${result.error})` : ""}`, actorName);
    if (result.delivery === "failed") return { ok: false, reason: result.error ?? "the send failed" };
    return { ok: true, text: subject, sent: { channel: message.channel, toMasked: maskRecipient(message.channel, c), body, messageId: message.id, delivery: result.delivery } };
  },
};

export const SNAPSHOT_LIMIT = 5000;

/** Load what Marley reads for each pre-joining candidate in the workspace(s). */
export async function loadSnapshots(where: { orgId?: string } = {}): Promise<CandidateSnapshot[]> {
  const rows = await db.candidate.findMany({
    where: { status: "pre_joining", ...(where.orgId ? { orgId: where.orgId } : {}) },
    include: {
      org: { select: { companionName: true } },
      recruiter: { select: { name: true } },
      checklist: { where: { required: true } },
      concerns: { where: { status: "open" } },
      scheduled: { where: { status: "sent", kind: { in: ["pulse", "message"] }, stepKey: { not: "welcome" } }, orderBy: { sentAt: "desc" }, take: 3 },
      messages: { where: { direction: "inbound" }, orderBy: { createdAt: "desc" }, take: 1 },
    },
    take: SNAPSHOT_LIMIT,
  });
  return rows.map((c) => ({
    id: c.id, orgId: c.orgId, firstName: c.firstName, recruiterId: c.recruiterId, recruiterName: c.recruiter?.name ?? null,
    status: c.status, joiningDate: c.joiningDate, offerAcceptedAt: c.offerAcceptedAt, lastConfirmedAt: c.lastConfirmedAt,
    lastInboundAt: c.lastInboundAt, optedOut: c.optedOut, engagementPaused: c.engagementPaused, arrivalReportedAt: c.arrivalReportedAt,
    hasContact: Boolean(c.email || c.phone), companionName: c.org.companionName,
    checklist: c.checklist.map((i) => ({ id: i.id, title: i.title, status: i.status, required: i.required, allowUpload: i.allowUpload, category: i.category, dueDate: i.dueDate })),
    concerns: c.concerns.map((k) => ({ id: k.id, category: k.category, severity: k.severity, createdAt: k.createdAt, requestedDate: k.requestedDate })),
    sentCheckins: c.scheduled.filter((x) => x.sentAt).map((x) => ({ sentAt: x.sentAt as Date })),
    lastInboundText: c.messages[0]?.body ?? null,
  }));
}
