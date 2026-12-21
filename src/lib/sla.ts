// Response-time targets for recruiter escalations. A concern that stays open past its
// target is shown as overdue everywhere; with CONCERN_SLA_ESCALATION on, the recruiter
// (and workspace admins) are emailed once and a `concern.sla_breached` webhook is sent.
//
// CONCERN_SLA_HOURS overrides the targets, e.g. "high:4,medium:24,low:72" (the default).

export const DEFAULT_SLA_HOURS = { high: 4, medium: 24, low: 72 } as const;
type Severity = keyof typeof DEFAULT_SLA_HOURS;

export function slaHours(source: Record<string, string | undefined> = process.env as Record<string, string | undefined>): Record<Severity, number> {
  const out: Record<Severity, number> = { ...DEFAULT_SLA_HOURS };
  for (const part of (source.CONCERN_SLA_HOURS ?? "").split(",")) {
    const [k, v] = part.split(":").map((x) => x.trim().toLowerCase());
    const n = Number(v);
    if ((k === "high" || k === "medium" || k === "low") && Number.isFinite(n) && n > 0) out[k] = n;
  }
  return out;
}

export function slaDueAt(concern: { severity: string; createdAt: Date }, hours = slaHours()) {
  const h = hours[(concern.severity as Severity)] ?? hours.medium;
  return new Date(concern.createdAt.getTime() + h * 3600_000);
}

export type SlaState = { dueAt: Date; overdue: boolean; met: boolean | null; hoursLeft: number };

/** met: resolved within target (true/false), or null while still open. */
export function slaState(concern: { severity: string; createdAt: Date; status: string; resolvedAt: Date | null }, now = new Date(), hours = slaHours()): SlaState {
  const dueAt = slaDueAt(concern, hours);
  const open = concern.status === "open";
  return {
    dueAt,
    overdue: open && now > dueAt,
    met: open ? null : Boolean(concern.resolvedAt && concern.resolvedAt <= dueAt),
    hoursLeft: Math.round((dueAt.getTime() - now.getTime()) / 3600_000),
  };
}
