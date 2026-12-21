import { test } from "node:test";
import assert from "node:assert/strict";
import { decideSuggestion, deliveryPlan, syncSuggestions } from "../src/lib/marley/service";
import { decideTrustOffer, evaluateTrust, streakOf, switchOffAutomatic } from "../src/lib/marley/trust";
import { trustConfig } from "../src/lib/marley/config";
import { isTrustEligible, TRUST_KINDS } from "../src/lib/marley/kinds";
import { getPrefs } from "../src/lib/marley/prefs";
import { ALL_ON, fakeDb, fakeEffects, snapshot, withEnv } from "./marley-fakes";

const now = new Date("2026-12-23T09:00:00Z");
const actor = { userId: "user_priya", name: "Priya" };

test("flag off: nothing is raised, decided or offered", async () => {
  await withEnv({ MARLEY_ENABLED: undefined, MARLEY_TRUST_DIAL: "1" }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    assert.deepEqual(await syncSuggestions(db, fx, { snapshots: [snapshot()], now }), { created: 0, refreshed: 0, expired: 0, auto: 0 });
    assert.equal(Object.values(tables).flat().length, 0);
    const r = await decideSuggestion(db, fx, { orgId: "org_a", actor, suggestionId: "x", accept: true, now });
    assert.equal(r.ok, false);
    assert.equal((await evaluateTrust(db, { orgId: "org_a", userId: "user_priya", kind: "doc_reminder", now })).offered, false);
  });
});

test("cards: raised once, refreshed while open, never repeated after a decision, closed when the reason goes", async () => {
  await withEnv({ MARLEY_ENABLED: "1" }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    assert.equal((await syncSuggestions(db, fx, { snapshots: [snapshot()], now })).created, 1);
    assert.equal((await syncSuggestions(db, fx, { snapshots: [snapshot()], now })).refreshed, 1);
    const card = tables.marleySuggestion[0];
    assert.equal(card.kind, "doc_reminder");
    assert.equal(card.recruiterId, "user_priya");
    const no = await decideSuggestion(db, fx, { orgId: "org_a", actor, suggestionId: String(card.id), accept: false, now });
    assert.ok(no.ok);
    assert.equal((await syncSuggestions(db, fx, { snapshots: [snapshot()], now })).created, 0, "a 'no' is not asked again");
    assert.equal(fx.runs.length, 0, "a no runs nothing");
    // A new open card for a different set of items, then the items are done: the card closes.
    const later = new Date(now.getTime() + 4 * 86_400_000);
    const s2 = snapshot({ checklist: snapshot().checklist.slice(0, 1) });
    assert.equal((await syncSuggestions(db, fx, { snapshots: [s2], now: later })).created, 1);
    const done = snapshot({ checklist: [] });
    assert.equal((await syncSuggestions(db, fx, { snapshots: [done], now: later })).expired, 1);
  });
});

test("reminders respect a per-joiner cooldown", async () => {
  await withEnv({ MARLEY_ENABLED: "1" }, async () => {
    const { db } = fakeDb();
    const fx = fakeEffects();
    await syncSuggestions(db, fx, { snapshots: [snapshot()], now });
    const s2 = snapshot({ checklist: snapshot().checklist.slice(1) }); // new key, same kind
    const r = await syncSuggestions(db, fx, { snapshots: [s2], now: new Date(now.getTime() + 86_400_000) });
    assert.equal(r.created, 0);
  });
});

test("a yes runs the step once; double taps and other workspaces can't", async () => {
  await withEnv({ MARLEY_ENABLED: "1" }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    await syncSuggestions(db, fx, { snapshots: [snapshot()], now });
    const id = String(tables.marleySuggestion[0].id);
    const other = await decideSuggestion(db, fx, { orgId: "org_b", actor, suggestionId: id, accept: true, now });
    assert.equal(other.ok, false, "another workspace can't see the card");
    const yes = await decideSuggestion(db, fx, { orgId: "org_a", actor, suggestionId: id, accept: true, now });
    assert.deepEqual(yes, { ok: true, sentence: "Done. Sanya messaged Ravi.", status: "done" });
    const again = await decideSuggestion(db, fx, { orgId: "org_a", actor, suggestionId: id, accept: true, now });
    assert.equal(again.ok, false);
    assert.equal(fx.runs.length, 1);
    const log = tables.marleyActivity.map((a) => String(a.text));
    assert.ok(log.some((t) => t.startsWith("Sanya sent Ravi (+91******0000) a WhatsApp message at 9:00 AM")), log.join("\n"));
  });
});

test("morning batching: urgent cards reach the recruiter now, others wait (or go now with batching off)", () => {
  assert.equal(deliveryPlan("urgent", true, true), "now");
  assert.equal(deliveryPlan("normal", true, true), "morning");
  assert.equal(deliveryPlan("normal", false, true), "now");
  assert.equal(deliveryPlan("normal", true, false), "now", "digest flag off: everything as before");
});

// ---- Trust dial ----

async function yeses(db: ReturnType<typeof fakeDb>["db"], fx: ReturnType<typeof fakeEffects>, n: number, kind = "doc_reminder", start = now) {
  for (let i = 0; i < n; i++) {
    const t = new Date(start.getTime() + i * 60_000);
    const s = snapshot({ id: `cand_${kind}_${i}_${start.getTime()}`, joiningDate: new Date(start.getTime() + 5 * 86_400_000), ...(kind === "confirm_arrival" ? { arrivalReportedAt: t, checklist: [] } : {}) });
    await syncSuggestions(db, fx, { snapshots: [s], now: t });
    const row = await db.marleySuggestion.findFirst({ where: { candidateId: s.id, kind, status: "open" } });
    await decideSuggestion(db, fx, { orgId: "org_a", actor, suggestionId: row!.id, accept: true, now: t });
  }
}

test("trust dial: the streak counts yeses up to the first no or undo", () => {
  assert.equal(streakOf(["done", "done", "declined", "done"]), 2);
  assert.equal(streakOf(["held", "done", "undone", "done"]), 2);
  assert.equal(streakOf(["done", "expired", "done"]), 2);
  assert.equal(trustConfig({ MARLEY_TRUST_STREAK: "1" }).streakLength, 10, "never below 3");
  assert.equal(trustConfig({ MARLEY_TRUST_STREAK: "5" }).streakLength, 5);
});

test("trust dial: offers once after 10 yeses; a yes on the offer makes new cards of that kind run on their own", async () => {
  await withEnv({ MARLEY_ENABLED: "1", MARLEY_TRUST_DIAL: "1" }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    await yeses(db, fx, 9);
    assert.equal((await evaluateTrust(db, { orgId: "org_a", userId: "user_priya", kind: "doc_reminder", now })).offered, false);
    await yeses(db, fx, 1, "doc_reminder", new Date(now.getTime() + 3600_000));
    const r = await evaluateTrust(db, { orgId: "org_a", userId: "user_priya", kind: "doc_reminder", now });
    assert.equal(r.offered, true);
    assert.equal((await evaluateTrust(db, { orgId: "org_a", userId: "user_priya", kind: "doc_reminder", now })).offered, false, "one open offer at a time");
    const offer = tables.marleyTrustOffer[0];
    assert.match(String(offer.message), /^You've said yes to the last 10 document reminders I suggested\. Want me to remind joiners/);
    const other = await decideTrustOffer(db, { orgId: "org_a", userId: "user_other", offerId: String(offer.id), accept: true, now });
    assert.equal(other.ok, false, "only the offer's own recruiter can answer it");
    const yes = await decideTrustOffer(db, { orgId: "org_a", userId: "user_priya", offerId: String(offer.id), accept: true, now });
    assert.ok(yes.ok);
    assert.deepEqual((await getPrefs(db, "org_a", "user_priya")).auto_kinds, ["doc_reminder"]);
    const before = fx.runs.length;
    const auto = await syncSuggestions(db, fx, { snapshots: [snapshot({ id: "cand_new" })], now: new Date(now.getTime() + 7200_000) });
    assert.equal(auto.auto, 1);
    assert.equal(fx.runs.length, before + 1);
    assert.equal(tables.marleySuggestion.find((s) => s.candidateId === "cand_new")?.status, "auto_done");
    // Another recruiter's joiners still get asked.
    await syncSuggestions(db, fx, { snapshots: [snapshot({ id: "cand_other", recruiterId: "user_other" })], now: new Date(now.getTime() + 7200_000) });
    assert.equal(tables.marleySuggestion.find((s) => s.candidateId === "cand_other")?.status, "open");
  });
});

test("trust dial: never for outcomes, terms, concerns, arrival confirmation or corrections", async () => {
  for (const k of ["confirm_arrival", "date_change_review", "concern_followup", "correction", "make_offer", "salary_change"]) assert.equal(isTrustEligible(k), false, k);
  assert.deepEqual([...TRUST_KINDS].sort(), ["checkin_followup", "date_confirm_reminder", "doc_reminder"]);
  await withEnv({ MARLEY_ENABLED: "1", MARLEY_TRUST_DIAL: "1" }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    await yeses(db, fx, 12, "confirm_arrival");
    assert.equal((await evaluateTrust(db, { orgId: "org_a", userId: "user_priya", kind: "confirm_arrival", now })).offered, false);
    // A forged offer row for an ineligible kind is withdrawn, never accepted.
    const forged = await db.marleyTrustOffer.create({ data: { orgId: "org_a", userId: "user_priya", kind: "confirm_arrival", status: "open", streak: 12, message: "x" } });
    const r = await decideTrustOffer(db, { orgId: "org_a", userId: "user_priya", offerId: forged.id, accept: true, now });
    assert.equal(r.ok, false);
    assert.equal(tables.marleyTrustOffer.find((o) => o.id === forged.id)?.status, "withdrawn");
    assert.deepEqual((await getPrefs(db, "org_a", "user_priya")).auto_kinds, []);
  });
});

test("trust dial: a no or switching off resets the run and starts a 30-day cooldown", async () => {
  await withEnv({ MARLEY_ENABLED: "1", MARLEY_TRUST_DIAL: "1" }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    await yeses(db, fx, 10);
    await evaluateTrust(db, { orgId: "org_a", userId: "user_priya", kind: "doc_reminder", now });
    const offer = tables.marleyTrustOffer[0];
    const no = await decideTrustOffer(db, { orgId: "org_a", userId: "user_priya", offerId: String(offer.id), accept: false, now });
    assert.match(no.sentence, /won't offer this again for 30 days/);
    assert.equal((await evaluateTrust(db, { orgId: "org_a", userId: "user_priya", kind: "doc_reminder", now: new Date(now.getTime() + 2 * 86_400_000) })).reason, "cooldown");
    const after = new Date(now.getTime() + 31 * 86_400_000);
    assert.equal((await evaluateTrust(db, { orgId: "org_a", userId: "user_priya", kind: "doc_reminder", now: after })).reason, "short_streak", "yeses before the no never count again");
    await yeses(db, fx, 10, "doc_reminder", new Date(after.getTime() + 60_000));
    assert.equal((await evaluateTrust(db, { orgId: "org_a", userId: "user_priya", kind: "doc_reminder", now: new Date(after.getTime() + 3600_000) })).offered, true, "a new run after the cooldown can be offered");
    // Switching off an automatic kind is always allowed and counts as a no.
    const off = await switchOffAutomatic(db, { orgId: "org_a", userId: "user_priya", kind: "checkin_followup", now });
    assert.match(off.sentence, /already ask you/);
  });
});
