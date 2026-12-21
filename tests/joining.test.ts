import { test } from "node:test";
import assert from "node:assert/strict";
import { PriorEngagementSchema, priorEngagementFromCsv, priorEngagementText } from "../src/lib/prior-engagement";
import { computeReadiness } from "../src/lib/engine/readiness";
import { arrivalAction } from "../src/lib/engine/arrival";
import { checkReply, concernForFindings, guardMode, safeHandOff } from "../src/lib/ai/guard";
import { interpretWithRules } from "../src/lib/ai/rules";
import type { ConversationContext } from "../src/lib/ai/types";
import { slaHours, slaState } from "../src/lib/sla";
import { DEFAULT_COMPANION_NAME } from "../src/lib/constants";
import { DEFAULT_STEPS } from "../src/lib/engine/default-campaign";
import { render } from "../src/lib/engine/template";

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const now = day("2026-11-01");

const base = {
  status: "pre_joining", joiningDate: day("2026-12-15"), originalJoiningDate: day("2026-12-15"), offerAcceptedAt: day("2026-10-20"),
  lastConfirmedAt: null as Date | null, lastInboundAt: null as Date | null, optedOut: false,
  org: { timezone: "UTC" }, checklist: [], concerns: [] as { severity: string; summary: string }[], scheduled: [],
};

// ---- Prior engagement (cooling-off handover) ----

test("priorEngagement: validated with limits", () => {
  assert.ok(PriorEngagementSchema.safeParse({ riskLevel: "high", reasons: ["Missed one interview slot"], replySpeedMedianHours: 2, missedSteps: 1, source: "intalent" }).success);
  assert.ok(!PriorEngagementSchema.safeParse({ riskLevel: "severe", reasons: [] }).success, "unknown risk level");
  assert.ok(!PriorEngagementSchema.safeParse({ riskLevel: "low", reasons: ["a", "b", "c", "d", "e", "f"] }).success, "max 5 reasons");
  assert.ok(!PriorEngagementSchema.safeParse({ riskLevel: "low", reasons: ["x".repeat(201)] }).success, "reasons ≤ 200 chars");
  assert.ok(!PriorEngagementSchema.safeParse({ riskLevel: "low", reasons: [], score: 0.9 }).success, "no unknown fields");
  assert.ok(!PriorEngagementSchema.safeParse({ riskLevel: "low", missedSteps: -1 }).success);
});

test("priorEngagement: explainable text for recruiters", () => {
  const p = PriorEngagementSchema.parse({ riskLevel: "medium", replySpeedMedianHours: 2, missedSteps: 1, reasons: ["Missed one interview slot"] });
  assert.equal(priorEngagementText(p), "Before the offer: usually replied within 2 hours; missed one interview slot");
  const q = PriorEngagementSchema.parse({ riskLevel: "high", missedSteps: 2, reasons: [] });
  assert.equal(priorEngagementText(q), "Before the offer: missed two scheduled steps");
});

test("priorEngagement: shown in readiness but never pushes to intervention on its own", () => {
  const high = JSON.stringify({ riskLevel: "high", replySpeedMedianHours: 30, reasons: ["Went quiet for a week before the offer"] });
  const r = computeReadiness({ ...base, priorEngagement: high }, now);
  assert.equal(r.level, "needs_attention");
  assert.ok(r.reasons.some((x) => x.text.startsWith("Before the offer: usually took about 1 day to reply")));
  const confirmed = computeReadiness({ ...base, priorEngagement: high, lastConfirmedAt: day("2026-10-25") }, now);
  assert.equal(confirmed.level, "on_track", "once they confirm after the offer it is context only");
  const low = computeReadiness({ ...base, priorEngagement: JSON.stringify({ riskLevel: "low", replySpeedMedianHours: 0.5, reasons: [] }) }, now);
  assert.equal(low.level, "on_track");
  assert.equal(low.reasons.find((x) => x.text.startsWith("Before the offer"))?.tone, "positive");
  const garbage = computeReadiness({ ...base, priorEngagement: "{not json" }, now);
  assert.equal(garbage.level, "on_track");
});

test("priorEngagement: CSV columns", () => {
  assert.equal(priorEngagementFromCsv({ first_name: "A" }), null);
  const ok = priorEngagementFromCsv({ prior_risk_level: "High", prior_reasons: "Missed one interview slot | Slow to reply", prior_reply_speed_median_hours: "6" });
  assert.ok(ok && "value" in ok);
  assert.deepEqual(ok.value.reasons, ["Missed one interview slot", "Slow to reply"]);
  const bad = priorEngagementFromCsv({ prior_risk_level: "extreme" });
  assert.ok(bad && "error" in bad);
});

// ---- Day-1 arrival ----

test("arrival: the recruiter confirms by default; the flag restores auto-join", () => {
  assert.equal(arrivalAction(false, {}), "ask_recruiter");
  assert.equal(arrivalAction(true, {}), "none");
  assert.equal(arrivalAction(false, { AUTO_MARK_JOINED_ON_ARRIVAL: "1" }), "mark_joined");
  const r = computeReadiness({ ...base, arrivalReportedAt: day("2026-11-01") }, now);
  assert.equal(r.reasons[0].tone, "positive");
  assert.match(r.reasons[0].text, /Confirm to mark them joined/);
});

// ---- Never negotiate: output check ----

test("guard: flags replies that negotiate, promise pay or approve dates", () => {
  const bad = [
    "Good news, we can increase your salary to match.",
    "I'll match their offer if you stay with us.",
    "We could offer you a joining bonus of $5,000.",
    "That works: the package will be 32 LPA.",
    "I've approved your new joining date of 15 January.",
    "Your new start date is 15 January.",
    "Your extension has been approved.",
    "We guarantee a promotion after six months.",
    "Please note your offer will be withdrawn if you don't confirm today.",
  ];
  for (const b of bad) assert.ok(checkReply(b).length > 0, `should flag: ${b}`);
});

test("guard: allows safe replies and employer-approved figures", () => {
  const ok = [
    "Thanks for raising this. I can't discuss or change offer terms myself, but I've asked Jordan to get back to you.",
    "I've passed your joining-date request to Jordan; they'll confirm whether the change works.",
    "I can raise this with your recruiter.",
    "Health benefits start on your first day.",
    "Files must be 10 MB or smaller.",
  ];
  for (const o of ok) assert.deepEqual(checkReply(o), [], `should allow: ${o}`);
  assert.deepEqual(checkReply("The relocation allowance is $2,000, paid with your first salary.", ["The relocation allowance is $2,000, paid with your first salary."]), []);
});

test("guard: none of the rules engine's own replies trip the check", () => {
  const ctx: ConversationContext = {
    company: "Acme", companion: DEFAULT_COMPANION_NAME,
    candidate: { firstName: "Sarah", position: "Engineer", joiningDate: day("2026-11-15"), location: "SF", hiringManagerName: "Dana", recruiterName: "Jordan" },
    knowledge: [], language: "en", details: { firstDayTime: "9:30 AM", firstDayAddress: null, firstDayNotes: null },
    checklist: [], history: [], lastPromptKind: "pulse", now: day("2026-10-24"),
  };
  const msgs = ["1", "2", "3", "4", "Can we revisit the salary?", "I got another offer", "My employer wants me to stay, can I push my start date by two weeks?", "I won't be joining", "STOP", "Is there parking?", "thanks"];
  for (const m of msgs) assert.deepEqual(checkReply(interpretWithRules(m, ctx).reply), [], m);
});

test("guard: hand-off message and escalation category", () => {
  assert.match(safeHandOff("Sarah", "Jordan"), /only Jordan can discuss/);
  assert.equal(concernForFindings([{ rule: "amount", text: "$5,000" }]), "salary");
  assert.equal(concernForFindings([{ rule: "date_approval", text: "x" }]), "joining_date_change");
  assert.equal(concernForFindings([{ rule: "pressure", text: "x" }]), "other");
  assert.equal(guardMode({}), "enforce");
  assert.equal(guardMode({ REPLY_GUARD_MODE: "log" }), "log");
});

// ---- Escalation response-time targets ----

test("sla: targets by severity, overridable, with overdue and met", () => {
  assert.deepEqual(slaHours({}), { high: 4, medium: 24, low: 72 });
  assert.deepEqual(slaHours({ CONCERN_SLA_HOURS: "high:2, low:48, bogus:1" }), { high: 2, medium: 24, low: 48 });
  const created = new Date("2026-11-01T08:00:00Z");
  const open = slaState({ severity: "high", createdAt: created, status: "open", resolvedAt: null }, new Date("2026-11-01T13:00:00Z"), slaHours({}));
  assert.equal(open.overdue, true);
  const met = slaState({ severity: "medium", createdAt: created, status: "resolved", resolvedAt: new Date("2026-11-01T20:00:00Z") }, new Date("2026-11-05T00:00:00Z"), slaHours({}));
  assert.equal(met.met, true);
  assert.equal(met.overdue, false);
});

// ---- Sanya ----

test("companion: Sanya is the default name and journeys use the workspace's name", () => {
  assert.equal(DEFAULT_COMPANION_NAME, "Sanya");
  const welcome = DEFAULT_STEPS.find((s) => s.key === "welcome")!;
  assert.match(render(welcome.body, { companion: DEFAULT_COMPANION_NAME, firstName: "A", position: "B", company: "C", joiningDate: "D", portalLink: "E" }), /I'm Sanya, your joining companion/);
  assert.match(render(welcome.body, { companion: "Riya", firstName: "A", position: "B", company: "C", joiningDate: "D", portalLink: "E" }), /I'm Riya/, "custom names are kept");
});
