import { db } from "../db";
import { sendMessage } from "../channels";
import { CONCERN_CATEGORIES, type ConcernCategory } from "../constants";
import { logEvent } from "../events";
import { FLAGS, flag } from "../flags";
import { slaHours, slaState } from "../sla";
import { emitWebhook } from "../webhooks";

const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");

/**
 * Escalate concerns that have missed their response-time target (once each). Off unless
 * CONCERN_SLA_ESCALATION is on; overdue concerns are shown in the app either way.
 */
export async function escalateOverdueConcerns(now = new Date()) {
  if (!flag(FLAGS.CONCERN_SLA_ESCALATION)) return { escalated: 0 };
  const hours = slaHours();
  const open = await db.concern.findMany({
    where: { status: "open", escalatedAt: null, candidate: { status: "pre_joining" } },
    include: { candidate: true, assignee: true, org: { include: { users: { where: { role: "admin" } } } } },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  let escalated = 0;
  for (const k of open) {
    const sla = slaState(k, now, hours);
    if (!sla.overdue) continue;
    const label = CONCERN_CATEGORIES[k.category as ConcernCategory]?.label ?? k.category;
    const name = `${k.candidate.firstName} ${k.candidate.lastName}`.trim();
    const to = [...new Set([k.assignee?.email, ...k.org.users.map((u) => u.email)].filter(Boolean) as string[])];
    for (const email of to) {
      await sendMessage({
        channel: "email", to: { email }, fromName: `Joining Assurance at ${k.org.name}`,
        subject: `Overdue: ${label} for ${name}`,
        body: [
          `${name}'s ${label.toLowerCase()} concern has been open past its ${k.severity}-priority response target.`,
          "", `"${k.summary}"`, "", `Suggested action: ${k.suggestedAction}`, "", `${appUrl()}/candidates/${k.candidateId}`,
        ].join("\n"),
      });
    }
    await db.concern.update({ where: { id: k.id }, data: { escalatedAt: now } });
    await logEvent(k.candidateId, "concern_escalated", `${label} passed its response target; escalated to ${to.length} teammate${to.length === 1 ? "" : "s"}`, "system");
    await emitWebhook(k.orgId, "concern.sla_breached", { concernId: k.id, candidateId: k.candidateId, externalId: k.candidate.externalId, category: k.category, severity: k.severity, dueAt: sla.dueAt });
    escalated++;
  }
  return { escalated };
}
