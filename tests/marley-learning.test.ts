import { test } from "node:test";
import assert from "node:assert/strict";
import { answerAskOffer, detectRhythm, nextSlot, offerForRecruiter, recordAsk, runStandingRequests, stopStandingRequest, type AnswerProducer } from "../src/lib/marley/asks";
import { answerAutomationOffer, detectAndOffer, detectManualPatterns, forbiddenReason, stopAutomation, toTemplate, type JourneyPort, type ManualMessage, type ManualSource } from "../src/lib/marley/automate";
import { personalStepsFor } from "../src/lib/engine/schedule";
import { MARLEY_TOOLS, runMarleyTool, type ToolContext } from "../src/lib/marley/tools";
import { getPrefs } from "../src/lib/marley/prefs";
import { undoLatest } from "../src/lib/marley/undo";
import { ALL_ON, fakeDb, fakeEffects, withEnv } from "./marley-fakes";

const DAY = 86_400_000;
const at = (s: string) => new Date(s);

// ---- Recurring asks ----

test("rhythm: most Mondays (a day either side counts) in 3 different weeks", () => {
  const now = at("2026-12-23T12:00:00Z");
  const asks = [at("2026-12-07T09:20:00Z"), at("2026-12-15T10:00:00Z") /* Tuesday */, at("2026-12-21T09:40:00Z")];
  assert.deepEqual(detectRhythm(asks, now, "UTC"), { cadence: "weekly", weekday: 1, time: "09:00", occasions: 3 });
  assert.equal(detectRhythm(asks.slice(0, 2), now, "UTC"), null, "two weeks isn't a habit");
  assert.equal(detectRhythm([at("2026-11-02T09:00:00Z"), ...asks.slice(1)], now, "UTC"), null, "only the last 28 days count");
  const weekdays = Array.from({ length: 12 }, (_, i) => new Date(at("2026-12-07T06:00:00Z").getTime() + i * DAY)).filter((d) => d.getUTCDay() % 6 !== 0);
  assert.equal(detectRhythm(weekdays, now, "UTC")?.cadence, "weekdays");
  assert.equal(detectRhythm(weekdays, now, "UTC")?.time, "07:00", "never earlier than 7 AM");
});

test("next slot is in the recruiter's own zone", () => {
  const next = nextSlot({ cadence: "weekly", weekday: 1, time: "09:00" }, at("2026-12-23T00:00:00Z"), "Asia/Kolkata");
  assert.equal(next.toISOString(), "2026-12-28T03:30:00.000Z");
});

test("asks: per recruiter, offered once, a yes answers on schedule, a no waits 30 days", async () => {
  await withEnv({ ...ALL_ON }, async () => {
    const { db, tables } = fakeDb();
    for (const t of ["2026-12-07T09:20:00Z", "2026-12-14T09:10:00Z", "2026-12-21T09:40:00Z"]) {
      await recordAsk(db, { orgId: "org_a", userId: "user_priya", intent: "unconfirmed", now: at(t) });
      await recordAsk(db, { orgId: "org_a", userId: "user_priya", intent: "unconfirmed", now: new Date(at(t).getTime() + 60_000) });
      await recordAsk(db, { orgId: "org_a", userId: "user_sam", intent: "unconfirmed", now: at(t) });
    }
    assert.equal(tables.marleyAsk.filter((a) => a.userId === "user_priya").length, 3, "repeats within 10 minutes count once");
    assert.equal((await recordAsk(db, { orgId: "org_a", userId: "user_priya", intent: "salary_of_joiners", now: at("2026-12-22T09:00:00Z") })).recorded, false, "only known questions");
    const now = at("2026-12-22T10:00:00Z");
    const offer = await offerForRecruiter(db, { orgId: "org_a", userId: "user_priya", timeZone: "UTC", now });
    assert.equal(offer?.message, "You ask who hasn't confirmed their joining date most Mondays. Want me to have it ready each Monday at 9:00 AM?");
    assert.equal(await offerForRecruiter(db, { orgId: "org_a", userId: "user_priya", timeZone: "UTC", now }), null, "one open offer at a time");
    const sam = await offerForRecruiter(db, { orgId: "org_a", userId: "user_sam", timeZone: "UTC", now });
    assert.ok(sam && sam.userId === "user_sam", "Sam's own asks make Sam's own offer");
    const no = await answerAskOffer(db, { orgId: "org_a", userId: "user_sam", requestId: sam!.id, accept: false, now });
    assert.match(no.sentence, /won't suggest that again for 30 days/);
    assert.equal(await offerForRecruiter(db, { orgId: "org_a", userId: "user_sam", timeZone: "UTC", now: new Date(now.getTime() + DAY) }), null);
    const other = await answerAskOffer(db, { orgId: "org_a", userId: "user_sam", requestId: offer!.id, accept: true, now });
    assert.equal(other.ok, false, "only the recruiter it was offered to");
    const yes = await answerAskOffer(db, { orgId: "org_a", userId: "user_priya", requestId: offer!.id, accept: true, time: "08:30", now });
    assert.equal(yes.sentence, "Done. I'll have the list of who hasn't confirmed ready for you each Monday at 8:30 AM.");
    const calls: string[] = [];
    const produce: AnswerProducer = async (p) => { calls.push(`${p.userId}:${p.intent}`); return { title: "x", items: [{ candidateId: "c1", name: "Ravi", detail: "joins Mon" }] }; };
    assert.equal((await runStandingRequests(db, produce, at("2026-12-28T08:00:00Z"))).answered, 0);
    assert.equal((await runStandingRequests(db, produce, at("2026-12-28T08:31:00Z"))).answered, 1);
    assert.equal((await runStandingRequests(db, produce, at("2026-12-28T09:30:00Z"))).answered, 0, "once per slot");
    assert.deepEqual(calls, ["user_priya:unconfirmed"]);
    const undo = await undoLatest(db, { orgId: "org_a", userId: "user_priya", now: at("2026-12-28T10:00:00Z") });
    assert.equal(undo.ok, true, "the schedule can be stopped with undo");
    assert.equal((await stopStandingRequest(db, { orgId: "org_a", userId: "user_priya", requestId: offer!.id })).ok, false, "already stopped");
  });
});

test("asks: nothing recorded with the flag off or when the recruiter said stop noticing", async () => {
  await withEnv({ MARLEY_ENABLED: "1", MARLEY_RECURRING_ASKS: undefined }, async () => {
    const { db } = fakeDb();
    assert.equal((await recordAsk(db, { orgId: "org_a", userId: "u", intent: "unconfirmed" })).recorded, false);
  });
  await withEnv({ ...ALL_ON }, async () => {
    const { db } = fakeDb();
    const ctx: ToolContext = { db, effects: fakeEffects(), orgId: "org_a", userId: "u", userName: "U", orgTimeZone: "UTC" };
    await runMarleyTool(ctx, "set_question_suggestions", { on: false });
    assert.equal((await recordAsk(db, { orgId: "org_a", userId: "u", intent: "unconfirmed" })).recorded, false);
  });
});

// ---- Repeated manual work ----

const joinDay = (i: number) => new Date(at("2026-12-10T00:00:00Z").getTime() + i * DAY);
const msg = (i: number, body = "Hi NAME, looking forward to seeing you tomorrow. Ask for me at reception."): ManualMessage => ({
  candidateId: `c${i}`, firstName: `Name${i}`, body: body.replace("NAME", `Name${i}`),
  sentAt: new Date(joinDay(i).getTime() - DAY + 15 * 3600_000), joiningDate: joinDay(i), offerAcceptedAt: new Date(joinDay(i).getTime() - 30 * DAY),
});
const now = at("2026-12-20T12:00:00Z");

test("manual work: the same message the day before joining for 5+ joiners, consistently, becomes a pattern", () => {
  const messages = [0, 1, 2, 3, 4, 5].map((i) => msg(i));
  const joiners = messages.map((m) => ({ candidateId: m.candidateId, joiningDate: m.joiningDate, offerAcceptedAt: m.offerAcceptedAt }));
  const [p] = detectManualPatterns(messages, joiners, now, { minOccurrences: 5, windowDays: 14 });
  assert.equal(p.key, "before_joining:1");
  assert.equal(p.occurrences, 6);
  assert.equal(p.template, "Hi {{firstName}}, looking forward to seeing you tomorrow. Ask for me at reception.");
  const many = [...joiners, ...[6, 7, 8].map((i) => ({ candidateId: `x${i}`, joiningDate: joinDay(i - 5), offerAcceptedAt: joinDay(-30) }))];
  assert.equal(detectManualPatterns(messages, many, now, { minOccurrences: 5, windowDays: 14 }).length, 0, "below 80% consistency");
  assert.equal(detectManualPatterns(messages.slice(0, 4), joiners, now, { minOccurrences: 5, windowDays: 14 }).length, 0, "too few");
});

test("manual work: never offered for pay, terms, outcomes, links or commitments", () => {
  assert.ok(forbiddenReason("Hi {{firstName}}, your salary is confirmed"));
  assert.ok(forbiddenReason("We can match the other offer"));
  assert.ok(forbiddenReason("Map: https://maps.example.com/x"));
  assert.equal(forbiddenReason("See you tomorrow at 9!"), null);
  assert.equal(toTemplate("Hi Ravi, Ravindra will meet you", "Ravi"), "Hi {{firstName}}, Ravindra will meet you");
  const messages = [0, 1, 2, 3, 4].map((i) => msg(i, "Hi NAME, your CTC letter is ready"));
  assert.equal(detectManualPatterns(messages, [], now, { minOccurrences: 5, windowDays: 14 }).length, 0);
});

test("manual work: offer once, a yes adds a personal journey step through POFU's own journeys, stop removes it", async () => {
  await withEnv({ ...ALL_ON }, async () => {
    const { db, tables } = fakeDb();
    const source: ManualSource = {
      async messages({ userId }) { return userId === "user_priya" ? [0, 1, 2, 3, 4].map((i) => msg(i)) : []; },
      async joiners() { return []; },
    };
    const added: unknown[] = [], removed: string[] = [];
    const journey: JourneyPort = { async addPersonalStep(p) { added.push(p); return { steps: 2 }; }, async removePersonalStep(p) { removed.push(p.key); return { steps: 2 }; } };
    assert.equal(await detectAndOffer(db, source, { orgId: "org_a", userId: "user_sam", companionName: "Sanya", now }), null, "only the recruiter's own messages count");
    const offer = await detectAndOffer(db, source, { orgId: "org_a", userId: "user_priya", companionName: "Sanya", now });
    assert.equal(offer?.message, "You've messaged 5 of your joiners yourself the day before they join in the last 2 weeks. Want Sanya to send it as part of their journey from now on? Looking back, it would have gone to 5 joiners in the last 2 weeks.");
    assert.equal(await detectAndOffer(db, source, { orgId: "org_a", userId: "user_priya", companionName: "Sanya", now }), null, "asked once");
    const bad = await answerAutomationOffer(db, { orgId: "org_a", userId: "user_priya", offerId: offer!.id, accept: true, body: "We'll increase your salary", journey, now });
    assert.equal(bad.ok, false);
    assert.equal(added.length, 0);
    const yes = await answerAutomationOffer(db, { orgId: "org_a", userId: "user_priya", offerId: offer!.id, accept: true, body: "Hi {{firstName}}, see you tomorrow!", journey, now });
    assert.ok(yes.ok);
    assert.deepEqual(added[0], { orgId: "org_a", userId: "user_priya", key: `marley_${offer!.id}`, anchor: "before_joining", offset: 1, body: "Hi {{firstName}}, see you tomorrow!" });
    const twice = await answerAutomationOffer(db, { orgId: "org_a", userId: "user_priya", offerId: offer!.id, accept: true, journey, now });
    assert.equal(twice.ok, false, "a double tap can't add it twice");
    const stop = await stopAutomation(db, { orgId: "org_a", userId: "user_priya", offerId: offer!.id, journey, now });
    assert.ok(stop.ok);
    assert.deepEqual(removed, [`marley_${offer!.id}`]);
    assert.equal(tables.marleyAutomationOffer[0].status, "stopped");
    assert.equal(await detectAndOffer(db, source, { orgId: "org_a", userId: "user_priya", companionName: "Sanya", now: new Date(now.getTime() + DAY) }), null, "cooldown after a stop");
  });
});

test("personal steps only apply to their recruiter's joiners", () => {
  const steps = [{ key: "welcome", ownerUserId: null }, { key: "marley_1", ownerUserId: "user_priya" }];
  assert.deepEqual(personalStepsFor(steps, "user_priya").map((s) => s.key), ["welcome", "marley_1"]);
  assert.deepEqual(personalStepsFor(steps, "user_sam").map((s) => s.key), ["welcome"]);
  assert.deepEqual(personalStepsFor(steps, null).map((s) => s.key), ["welcome"]);
});

// ---- Plain-words tools ----

test("every tool has a name, a description and a typed input", () => {
  const names = MARLEY_TOOLS.map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  for (const t of MARLEY_TOOLS) assert.ok(t.description.length > 20 && t.input, t.name);
  for (const n of ["set_morning_card_time", "set_morning_card", "set_time_zone", "set_hold_window", "set_automatic", "set_question_suggestions", "set_automation_offers"]) assert.ok(names.includes(n), n);
});

test("plain-words preferences: confirmation sentence, validation, logged and undoable", async () => {
  await withEnv({ ...ALL_ON }, async () => {
    const { db, tables } = fakeDb();
    const base: ToolContext = { db, effects: fakeEffects(), orgId: "org_a", userId: "user_priya", userName: "Priya", orgTimeZone: "UTC" };
    let tick = at("2026-12-23T09:00:00Z").getTime();
    const runTool = (name: string, args: unknown) => runMarleyTool({ ...base, now: new Date((tick += 1000)) }, name, args);
    assert.equal((await runTool("set_morning_card_time", { time: "8:20" })).confirmation, "Done. Your morning card will come at 8:15 AM on working days (it was 9:00 AM).");
    assert.equal((await runTool("set_hold_window", { seconds: 120 })).confirmation, `Done. I'll hold your candidates' messages for 2 minutes before sending, so you can say "undo that" (it was 1 minute).`);
    assert.equal((await runTool("set_hold_window", { seconds: 5000 })).ok, false);
    assert.equal((await runTool("set_time_zone", { timeZone: "Mars/Olympus" })).ok, false);
    assert.equal((await runTool("set_time_zone", { timeZone: "Asia/Kolkata" })).confirmation, "Done. I'll use Asia/Kolkata for your morning card and times (it was UTC).");
    assert.equal((await runTool("set_automatic", { kind: "confirm_arrival", on: true })).ok, false, "outcomes always need a yes");
    assert.equal((await runTool("set_automatic", { kind: "doc_reminder", on: true })).ok, true);
    assert.equal((await runTool("set_morning_card_time", { time: 9 })).ok, false, "typed input");
    assert.equal((await runTool("no_such_tool", {})).ok, false);
    const p = await getPrefs(db, "org_a", "user_priya");
    assert.deepEqual([p.digest_time, p.hold_seconds, p.timezone, p.auto_kinds], ["08:15", 120, "Asia/Kolkata", ["doc_reminder"]]);
    assert.equal(tables.marleyActivity.filter((a) => a.kind === "preference_changed").length, 4);
    const undo = await runTool("undo_last_action", {});
    assert.ok(undo.ok);
    assert.deepEqual((await getPrefs(db, "org_a", "user_priya")).auto_kinds, [], "undo switched it back");
    const workspace = await getPrefs(db, "org_a", "user_sam");
    assert.equal(workspace.digest_time, "09:00", "one recruiter's preference doesn't change another's");
    const log = await runTool("show_activity_log", { limit: 3 });
    assert.match(log.confirmation, /^Done\. I've put that back/);
  });
});
