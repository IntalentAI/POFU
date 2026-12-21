import { test } from "node:test";
import assert from "node:assert/strict";
import { decideSuggestion, releaseDueHeld, syncSuggestions } from "../src/lib/marley/service";
import { offerCorrection, undoActivity, undoLatest } from "../src/lib/marley/undo";
import { maskEmail, maskPhone } from "../src/lib/marley/activity";
import { getPrefs, setPref } from "../src/lib/marley/prefs";
import { isDigestDue, localParts, renderDigest, runMorningDigest } from "../src/lib/marley/digest";
import { buildFacts } from "../src/lib/marley/facts";
import { ALL_ON, fakeDb, fakeEffects, snapshot, withEnv } from "./marley-fakes";

const now = new Date("2026-12-23T09:00:00Z"); // Wednesday
const actor = { userId: "user_priya", name: "Priya" };
const sec = (n: number) => new Date(now.getTime() + n * 1000);

async function acceptOne(db: ReturnType<typeof fakeDb>["db"], fx: ReturnType<typeof fakeEffects>, s = snapshot()) {
  await syncSuggestions(db, fx, { snapshots: [s], now });
  const card = await db.marleySuggestion.findFirst({ where: { candidateId: s.id, status: "open" } });
  return decideSuggestion(db, fx, { orgId: "org_a", actor, suggestionId: card!.id, accept: true, now });
}

test("masking: recipients never appear in full", () => {
  assert.equal(maskEmail("ravi.kumar@example.com"), "r***@example.com");
  assert.equal(maskPhone("+91 98765 40000"), "+91******0000");
  assert.equal(maskPhone("98765"), "******");
});

test("hold window: a yes waits 60 s; 'undo that' before then cancels it and nothing is sent", async () => {
  await withEnv({ ...ALL_ON }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    const r = await acceptOne(db, fx);
    assert.ok(r.ok && r.status === "held");
    assert.match((r as { sentence: string }).sentence, /will send it at 9:01 AM; say "undo that"/);
    assert.equal(fx.runs.length, 0);
    assert.deepEqual(await releaseDueHeld(db, fx, sec(30)), { sent: 0, blocked: 0, deferred: 0 }, "not before the window ends");
    const u = await undoLatest(db, { orgId: "org_a", userId: "user_priya", now: sec(40) });
    assert.equal(u.ok, true);
    assert.equal(u.sentence, "Done. I stopped it before it went: nothing was sent to Ravi.");
    assert.equal((await releaseDueHeld(db, fx, sec(120))).sent, 0);
    assert.equal(fx.runs.length, 0);
    assert.equal(tables.marleySuggestion[0].status, "undone");
  });
});

test("after the window it is sent; undo then says honestly it can't be recalled and offers a correction", async () => {
  await withEnv({ ...ALL_ON }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    await acceptOne(db, fx);
    assert.equal((await releaseDueHeld(db, fx, sec(61))).sent, 1);
    assert.equal(fx.runs[0].actor, "Priya", "the recruiter who said yes is the actor");
    const u = await undoLatest(db, { orgId: "org_a", userId: "user_priya", now: sec(90) });
    assert.equal(u.ok, false);
    assert.equal(u.reason, "already_sent");
    assert.equal(u.sentence, "I can't recall a sent message. Sanya's WhatsApp reached Ravi at 9:01 AM. Want me to send a correction?");
    assert.equal(u.followUp?.kind, "send_correction");
    const c = await offerCorrection(db, { orgId: "org_a", userId: "user_priya", ...u.followUp!, now: sec(95) });
    assert.equal(c?.kind, "correction");
    const empty = await decideSuggestion(db, fx, { orgId: "org_a", actor, suggestionId: c!.id, accept: true, now: sec(100) });
    assert.equal(empty.ok, false, "a correction needs text");
    assert.ok(tables.marleyActivity.some((a) => a.kind === "undo_refused"));
    assert.ok(tables.marleyActivity.every((a) => !String(a.text).includes("98765")), "no raw numbers in the log");
  });
});

test("simulated sends: undo says nothing reached the joiner", async () => {
  await withEnv({ ...ALL_ON }, async () => {
    const { db } = fakeDb();
    const fx = fakeEffects();
    fx.delivery = "simulated";
    await acceptOne(db, fx);
    await releaseDueHeld(db, fx, sec(61));
    const u = await undoLatest(db, { orgId: "org_a", userId: "user_priya", now: sec(90) });
    assert.equal(u.reason, "simulated");
    assert.match(u.sentence, /^Nothing reached Ravi/);
  });
});

test("held sends re-check before going: opted out or no longer pre-joining blocks it; quiet hours defer it", async () => {
  await withEnv({ ...ALL_ON }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    await acceptOne(db, fx);
    fx.state = { canSend: true, quiet: true };
    assert.equal((await releaseDueHeld(db, fx, sec(61))).deferred, 1);
    fx.state = { canSend: false, quiet: false, reason: "the joiner opted out of messages" };
    assert.equal((await releaseDueHeld(db, fx, sec(62))).blocked, 1);
    assert.equal(fx.runs.length, 0);
    assert.equal(tables.marleySuggestion[0].status, "blocked");
  });
});

test("hold window 0 sends at once; undo off sends at once", async () => {
  await withEnv({ ...ALL_ON }, async () => {
    const { db } = fakeDb();
    const fx = fakeEffects();
    await setPref(db, { orgId: "org_a", userId: "user_priya", actorUserId: "user_priya", key: "hold_seconds", value: 0, sentence: "x", now });
    assert.equal((await acceptOne(db, fx)).ok, true);
    assert.equal(fx.runs.length, 1);
  });
  await withEnv({ MARLEY_ENABLED: "1", MARLEY_UNDO: undefined }, async () => {
    const { db } = fakeDb();
    const fx = fakeEffects();
    await acceptOne(db, fx);
    assert.equal(fx.runs.length, 1);
    assert.equal((await undoLatest(db, { orgId: "org_a", userId: "user_priya" })).reason, "off");
  });
});

test("undo puts back a 'no' and a preference change (only if unchanged since); internal steps only by their owner", async () => {
  await withEnv({ ...ALL_ON }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    await syncSuggestions(db, fx, { snapshots: [snapshot()], now });
    await decideSuggestion(db, fx, { orgId: "org_a", actor, suggestionId: String(tables.marleySuggestion[0].id), accept: false, now });
    const reopen = await undoLatest(db, { orgId: "org_a", userId: "user_priya", now });
    assert.equal(reopen.sentence, "Done. The card for Ravi is back in your feed.");
    assert.equal(tables.marleySuggestion[0].status, "open");

    const ch = await setPref(db, { orgId: "org_a", userId: "user_priya", actorUserId: "user_priya", key: "digest_time", value: "08:30", sentence: "Done.", now });
    assert.ok(ch.ok);
    const other = await undoActivity(db, { orgId: "org_a", userId: "user_other", activityId: (ch as { activityId: string }).activityId });
    assert.equal(other.reason, "not_found", "another recruiter can't undo it");
    const back = await undoLatest(db, { orgId: "org_a", userId: "user_priya", now });
    assert.ok(back.ok);
    assert.equal((await getPrefs(db, "org_a", "user_priya")).digest_time, "09:00");

    const c2 = await setPref(db, { orgId: "org_a", userId: "user_priya", actorUserId: "user_priya", key: "digest_time", value: "10:00", sentence: "Done.", now });
    await setPref(db, { orgId: "org_a", userId: "user_priya", actorUserId: "user_other", key: "digest_time", value: "11:00", sentence: "Done.", now });
    const stale = await undoActivity(db, { orgId: "org_a", userId: "user_priya", activityId: (c2 as { activityId: string }).activityId, now });
    assert.equal(stale.reason, "changed_since");
    assert.equal((await getPrefs(db, "org_a", "user_priya")).digest_time, "11:00");
  });
});

// ---- Morning card ----

test("local time: weekdays, time zones and the note time", () => {
  assert.deepEqual(localParts(new Date("2026-12-23T03:30:00Z"), "Asia/Kolkata"), { dateKey: "2026-12-23", weekday: 3, minutes: 9 * 60 });
  assert.equal(isDigestDue(new Date("2026-12-23T03:30:00Z"), "Asia/Kolkata", "09:00", false), true);
  assert.equal(isDigestDue(new Date("2026-12-23T03:00:00Z"), "Asia/Kolkata", "09:00", false), false, "before 9 local");
  assert.equal(isDigestDue(new Date("2026-12-23T03:30:00Z"), "Asia/Kolkata", "09:00", true), false, "once a day");
  assert.equal(isDigestDue(new Date("2026-12-26T10:00:00Z"), "UTC", "09:00", false), false, "not on Saturday");
});

test("one morning card per recruiter per working day, grouped by joiner; urgent cards aren't held", async () => {
  await withEnv({ ...ALL_ON }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    const early = new Date("2026-12-23T07:00:00Z");
    await syncSuggestions(db, fx, {
      now: early,
      snapshots: [
        snapshot({ lastConfirmedAt: null }), // two normal cards for Ravi
        snapshot({ id: "cand_asha", firstName: "Asha", joiningDate: new Date("2026-12-24T00:00:00Z") }), // joins tomorrow with open items: urgent
        snapshot({ id: "cand_li", firstName: "Li", recruiterId: "user_sam" }),
      ],
    });
    const urgent = tables.marleySuggestion.filter((s) => s.urgency === "urgent");
    assert.ok(urgent.length >= 1 && urgent.every((s) => s.notifiedAt), "urgent cards reach the recruiter at once");
    await setPref(db, { orgId: "org_a", userId: "user_sam", actorUserId: "user_sam", key: "timezone", value: "Asia/Singapore", sentence: "x", now: early });
    const tz = async () => "UTC";
    assert.equal((await runMorningDigest(db, tz, early)).notes, 1, "Sam's 9:00 in Singapore has passed (15:00); Priya's 9:00 UTC hasn't");
    const r = await runMorningDigest(db, tz, new Date("2026-12-23T09:05:00Z"));
    assert.equal(r.notes, 1);
    assert.equal((await runMorningDigest(db, tz, new Date("2026-12-23T11:00:00Z"))).notes, 0, "once a day");
    const priya = tables.marleyDigest.find((d) => d.userId === "user_priya");
    assert.equal(priya?.summary, "Good morning. 2 things for 1 joiner, none urgent.");
    assert.match(String(priya?.text), /^Good morning\.[\s\S]*\nRavi \(2\): /);
  });
});

test("batching off: held cards are released straight away", async () => {
  await withEnv({ ...ALL_ON }, async () => {
    const { db, tables } = fakeDb();
    const fx = fakeEffects();
    await setPref(db, { orgId: "org_a", userId: "user_priya", actorUserId: "user_priya", key: "batch_low_urgency", value: false, sentence: "x", now });
    await syncSuggestions(db, fx, { snapshots: [snapshot()], now });
    assert.ok(tables.marleySuggestion[0].notifiedAt, "with batching off a card goes at once");
  });
});

test("renderDigest wording", () => {
  const f = (name: string) => JSON.stringify({ ...buildFacts("doc_reminder", snapshot({ firstName: name }), now) });
  const r = renderDigest([
    { id: "1", candidateId: "a", kind: "doc_reminder", status: "open", urgency: "normal", facts: f("Ravi") },
    { id: "2", candidateId: "b", kind: "checkin_followup", status: "open", urgency: "normal", facts: f("Asha") },
  ]);
  assert.equal(r.summary, "Good morning. 2 things for 2 joiners, none urgent.");
  assert.deepEqual(r.groups.map((g) => g.name), ["Asha", "Ravi"]);
});
