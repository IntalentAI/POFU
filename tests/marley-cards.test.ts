import { test } from "node:test";
import assert from "node:assert/strict";
import { proposeFor } from "../src/lib/marley/suggest";
import { renderCard, CONCERN_WORDING } from "../src/lib/marley/cards";
import { buildFacts, clipQuote, isSafeCardText } from "../src/lib/marley/facts";
import { classifyUrgency, compareCards } from "../src/lib/marley/urgency";
import { SUGGESTION_KINDS, type SuggestionKind } from "../src/lib/marley/kinds";
import { messageFor, passesOutputCheck } from "../src/lib/marley/messages";
import { snapshot } from "./marley-fakes";

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const now = new Date("2026-12-23T09:00:00Z"); // Wednesday; Ravi joins Monday 28th

const card = (kind: SuggestionKind, s = snapshot(), concernId?: string, status = "open") => {
  const facts = buildFacts(kind, s, now, concernId);
  return renderCard({ kind, status, urgency: classifyUrgency(kind, facts).urgency, facts: JSON.stringify(facts) });
};

test("proactive card: open items, plain reason from facts, a ready question and what a yes does", () => {
  const c = card("doc_reminder");
  assert.equal(c.title, "Remind Ravi about 2 items");
  assert.equal(c.why, "Ravi hasn't completed Laptop pickup and Bank details and joins on Monday (in 5 days). 1 is past due.");
  assert.equal(c.question, "Want Sanya to remind Ravi?");
  assert.match(c.whatHappensOnYes ?? "", /^Sanya sends Ravi a reminder/);
  assert.equal(c.needsYes, true);
  assert.equal(c.whySource, "facts");
});

test("every kind has a reason, a title and no guessed pronouns, waiting or done", () => {
  const s = snapshot({
    arrivalReportedAt: now,
    concerns: [{ id: "k1", category: "competing_offer", severity: "high", createdAt: new Date(now.getTime() - 3 * 3600_000), requestedDate: null }],
  });
  for (const kind of Object.keys(SUGGESTION_KINDS) as SuggestionKind[]) {
    for (const status of ["open", "done", "held", "declined"]) {
      const c = card(kind, s, kind === "concern_followup" ? "k1" : undefined, status);
      const text = [c.title, c.why, c.question ?? "", c.whatHappensOnYes ?? "", c.statusLine].join(" ");
      assert.ok(c.why.length > 10, `${kind} has a reason`);
      assert.doesNotMatch(text, /\b(he|she|him|her|his|hers)\b/i, `${kind}/${status}: no guessed pronouns`);
      assert.doesNotMatch(text, /[$₹€£]|\b\d+\s?k\b|\blpa\b/i, `${kind}/${status}: no amounts`);
      if (status !== "open") assert.equal(c.needsYes, false);
    }
  }
});

test("concern cards use fixed wording, never the AI's summary; the quote is screened", () => {
  const s = snapshot({
    concerns: [{ id: "k1", category: "salary", severity: "medium", createdAt: new Date(now.getTime() - 26 * 3600_000), requestedDate: null }],
    lastInboundText: "Can you match 25 LPA? My current company offered more",
  });
  const c = card("concern_followup", s, "k1");
  assert.equal(c.why, `Ravi ${CONCERN_WORDING.salary} 1 day ago and joins on Monday (in 5 days).`);
  assert.equal(c.candidateQuote, null, "a quote that mentions pay is not shown");
  const ok = card("concern_followup", { ...s, lastInboundText: "I'm a bit worried about the commute" }, "k1");
  assert.deepEqual(ok.candidateQuote, { text: "I'm a bit worried about the commute", by: "Ravi" });
});

test("free text from the workspace is screened: unsafe item titles and names are left out", () => {
  assert.equal(isSafeCardText("Bank details"), true);
  assert.equal(isSafeCardText("Salary slip"), false);
  assert.equal(isSafeCardText("Call +91 98765 43210"), false);
  assert.equal(clipQuote("x".repeat(120))?.length, 80);
  const s = snapshot({ checklist: [{ id: "i9", title: "Last 3 salary slips", status: "pending", required: true, allowUpload: true, category: "employment", dueDate: null }] });
  const c = card("doc_reminder", s);
  assert.equal(c.why, "Ravi hasn't completed 1 item and joins on Monday (in 5 days).");
});

test("urgency: high concern, wavering, joining within 2 days with blockers interrupt; the rest wait", () => {
  const base = { daysToJoin: 10, openItemCount: 0, confirmed: true, concern: null };
  assert.equal(classifyUrgency("doc_reminder", { ...base, openItemCount: 2 }).urgency, "normal");
  assert.deepEqual(classifyUrgency("doc_reminder", { ...base, daysToJoin: 2, openItemCount: 1 }), { urgency: "urgent", reason: "joining_soon_blocked" });
  assert.deepEqual(classifyUrgency("date_confirm_reminder", { ...base, daysToJoin: 1, confirmed: false }), { urgency: "urgent", reason: "joining_soon_blocked" });
  assert.equal(classifyUrgency("doc_reminder", { ...base, daysToJoin: 3, openItemCount: 1 }).urgency, "normal");
  const concern = (category: string, severity: string) => ({ id: "k", category, label: "", severity, hoursOpen: 1 });
  assert.deepEqual(classifyUrgency("concern_followup", { ...base, concern: concern("reconsidering", "medium") }), { urgency: "urgent", reason: "wavering" });
  assert.deepEqual(classifyUrgency("concern_followup", { ...base, concern: concern("relocation", "high") }), { urgency: "urgent", reason: "high_concern" });
  assert.equal(classifyUrgency("concern_followup", { ...base, concern: concern("relocation", "medium") }).urgency, "normal");
});

test("feed order: urgent, then waiting for a yes, then soonest joiner", () => {
  const t = new Date();
  const rows = [
    { id: "a", urgency: "normal", status: "open", daysToJoin: 1, createdAt: t },
    { id: "b", urgency: "urgent", status: "open", daysToJoin: 9, createdAt: t },
    { id: "c", urgency: "normal", status: "open", daysToJoin: 0, createdAt: t },
  ];
  assert.deepEqual(rows.sort(compareCards).map((r) => r.id), ["b", "c", "a"]);
});

test("proposals: what Marley raises for a joiner", () => {
  const kinds = (s = snapshot()) => proposeFor(s, now).map((p) => p.kind).sort();
  assert.deepEqual(kinds(), ["doc_reminder"]);
  assert.deepEqual(kinds(snapshot({ lastConfirmedAt: null })), ["date_confirm_reminder", "doc_reminder"]);
  assert.deepEqual(kinds(snapshot({ engagementPaused: true })), [], "paused: no reminders");
  assert.deepEqual(kinds(snapshot({ optedOut: true, arrivalReportedAt: now })), ["confirm_arrival"], "opted out: nothing that messages them");
  assert.deepEqual(kinds(snapshot({ status: "joined" })), []);
  const sent = (d: string) => ({ sentAt: day(d) });
  assert.ok(kinds(snapshot({ lastInboundAt: day("2026-12-01"), sentCheckins: [sent("2026-12-15"), sent("2026-12-10")] })).includes("checkin_followup"));
  const dc = snapshot({ concerns: [{ id: "k2", category: "joining_date_change", severity: "medium", createdAt: now, requestedDate: day("2027-01-04") }], lastConfirmedAt: null });
  assert.deepEqual(kinds(dc), ["date_change_review", "doc_reminder"], "a date-change request replaces the confirmation reminder and its concern card");
  const review = card("date_change_review", dc.concerns.length ? dc : dc, "k2");
  assert.match(review.why, /from Monday, Dec 28 to Monday, Jan 4/);
  assert.equal(review.question, "Approve the new date?");
});

test("dedupe keys change when the reason changes", () => {
  const a = proposeFor(snapshot(), now)[0].dedupeKey;
  const b = proposeFor(snapshot({ checklist: snapshot().checklist.slice(1) }), now)[0].dedupeKey;
  assert.notEqual(a, b);
});

test("Sanya's messages for each card pass the companion's output check (never negotiates or promises)", () => {
  const ctx = { firstName: "Ravi", companionName: "Sanya", orgName: "Acme", recruiterName: "Priya", portalLink: "https://x/j/t", joiningDateText: "Monday, December 28", openItems: ["Bank details"] };
  for (const kind of ["doc_reminder", "checkin_followup", "date_confirm_reminder", "concern_followup"] as SuggestionKind[]) {
    const m = messageFor(kind, ctx);
    assert.ok(m && passesOutputCheck(m.body), kind);
  }
  assert.equal(passesOutputCheck("We can match the other offer"), false);
  assert.equal(messageFor("confirm_arrival", ctx), null);
});
