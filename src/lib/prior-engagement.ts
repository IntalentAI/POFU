import { z } from "zod";
import type { Reason } from "./engine/readiness";

// Engagement signals from before the offer (the "cooling-off handover" from the hiring
// process). Shown to recruiters as one explainable readiness indicator. On its own it can
// raise readiness to "Needs attention" at most, never "Intervention required", and it is
// never shown to the candidate or given to the AI companion.

export const PriorEngagementSchema = z.object({
  replySpeedMedianHours: z.number().min(0).max(24 * 90).optional(),
  missedSteps: z.number().int().min(0).max(100).optional(),
  riskLevel: z.enum(["low", "medium", "high"]),
  reasons: z.array(z.string().trim().min(1).max(200)).max(5).default([]),
  source: z.string().trim().max(100).optional(),
}).strict();

export type PriorEngagement = z.infer<typeof PriorEngagementSchema>;

export function parsePriorEngagement(json: string | null | undefined): PriorEngagement | null {
  if (!json) return null;
  try {
    const r = PriorEngagementSchema.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

function replySpeed(hours: number) {
  if (hours < 1) return "usually replied within the hour";
  if (hours < 24) { const h = Math.round(hours); return `usually replied within ${h} hour${h === 1 ? "" : "s"}`; }
  const d = Math.round(hours / 24);
  return `usually took about ${d} day${d === 1 ? "" : "s"} to reply`;
}

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const count = (n: number) => WORDS[n] ?? String(n);

/** "Before the offer: usually replied within 2 hours; missed one interview slot". */
export function priorEngagementText(p: PriorEngagement) {
  const parts: string[] = [];
  if (p.replySpeedMedianHours !== undefined) parts.push(replySpeed(p.replySpeedMedianHours));
  const reasons = p.reasons.map((r) => r.replace(/[.;\s]+$/, ""));
  const mentionsMissed = reasons.some((r) => /\bmiss/i.test(r));
  if (p.missedSteps !== undefined && p.missedSteps > 0 && !mentionsMissed) {
    parts.push(`missed ${count(p.missedSteps)} scheduled step${p.missedSteps === 1 ? "" : "s"}`);
  }
  parts.push(...reasons.map((r) => r.charAt(0).toLowerCase() + r.slice(1)));
  if (!parts.length) parts.push(`${p.riskLevel} engagement risk`);
  return `Before the offer: ${parts.join("; ")}${p.source ? ` (from ${p.source})` : ""}`;
}

/**
 * The readiness indicator for prior engagement and the most it may raise readiness to.
 * High risk can raise "Needs attention" only until the candidate confirms their joining
 * plans after the offer; after that it is shown for context only.
 */
export function priorEngagementReason(p: PriorEngagement, confirmedSinceOffer: boolean): { reason: Reason; raiseTo: "on_track" | "needs_attention" } {
  const text = priorEngagementText(p);
  if (p.riskLevel === "high" && !confirmedSinceOffer) return { reason: { tone: "warning", text }, raiseTo: "needs_attention" };
  if (p.riskLevel === "low") return { reason: { tone: "positive", text }, raiseTo: "on_track" };
  return { reason: { tone: "info", text }, raiseTo: "on_track" };
}

/**
 * Optional CSV columns: prior_risk_level (low|medium|high), prior_reasons (separated by "|"),
 * prior_reply_speed_median_hours, prior_missed_steps, prior_source. Returns null when the
 * row has none of them.
 */
export function priorEngagementFromCsv(row: Record<string, string | undefined>): { value: PriorEngagement } | { error: string } | null {
  const keys = ["prior_risk_level", "prior_reasons", "prior_reply_speed_median_hours", "prior_missed_steps", "prior_source"];
  if (!keys.some((k) => (row[k] ?? "").trim())) return null;
  const num = (k: string) => ((row[k] ?? "").trim() === "" ? undefined : Number(row[k]));
  const parsed = PriorEngagementSchema.safeParse({
    riskLevel: (row.prior_risk_level ?? "").trim().toLowerCase(),
    reasons: (row.prior_reasons ?? "").split("|").map((r) => r.trim()).filter(Boolean),
    replySpeedMedianHours: num("prior_reply_speed_median_hours"),
    missedSteps: num("prior_missed_steps"),
    source: (row.prior_source ?? "").trim() || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues.map((i) => `${i.path.join(".") || "prior engagement"}: ${i.message}`).join(", ") };
  return { value: parsed.data };
}
