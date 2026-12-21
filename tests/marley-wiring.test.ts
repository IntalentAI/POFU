import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runMarley } from "../src/lib/marley/run";
import { featureOn, marleyOn } from "../src/lib/marley/config";
import { withEnv } from "./marley-fakes";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

test("flags: Marley and every piece are off by default, and a piece needs Marley on", () => {
  assert.equal(marleyOn({}), false);
  for (const f of ["trust", "digest", "undo", "asks", "automate"] as const) {
    assert.equal(featureOn(f, {}), false);
    assert.equal(featureOn(f, { MARLEY_TRUST_DIAL: "1", MARLEY_MORNING_DIGEST: "1", MARLEY_UNDO: "1", MARLEY_RECURRING_ASKS: "1", MARLEY_AUTOMATE_MANUAL: "1" }), false, `${f} needs MARLEY_ENABLED`);
  }
  assert.equal(featureOn("undo", { MARLEY_ENABLED: "1", MARLEY_UNDO: "1" }), true);
});

test("flag off: the scheduler's Marley pass returns at once without touching the database", async () => {
  await withEnv({ MARLEY_ENABLED: undefined }, async () => {
    assert.deepEqual(await runMarley(new Date(), { sweep: true }), { enabled: false });
  });
});

test("wiring: the scheduler runs Marley; personal steps only reach their recruiter's joiners", () => {
  const dispatcher = src("src/lib/engine/dispatcher.ts");
  assert.match(dispatcher, /runMarley\(now, \{ sweep: sweepReadiness \}\)\.catch/);
  assert.match(dispatcher, /step\.ownerUserId && step\.ownerUserId !== candidate\.recruiterId/);
  assert.match(src("src/lib/engine/schedule.ts"), /personalStepsFor<CampaignStep>\(/);
  assert.match(src("src/app/(app)/actions.ts"), /ownerUserId: s\.ownerUserId/, "copying a journey keeps personal steps personal");
  assert.match(src("src/app/(app)/actions.ts"), /authorUserId: user\.id/, "manual messages record who wrote them");
});

test("wiring: the feed page and its actions are behind the flag and take the workspace from the session", () => {
  const page = src("src/app/(app)/marley/page.tsx");
  const actions = src("src/app/(app)/marley/actions.ts");
  assert.match(page, /if \(!marleyOn\(\)\) notFound\(\);/);
  assert.match(actions, /if \(!marleyOn\(\)\) notFound\(\);/);
  assert.match(actions, /orgId: user\.orgId, userId: user\.id/);
  assert.doesNotMatch(actions, /get\("orgId"\)|get\("userId"\)/);
  const layout = src("src/app/(app)/layout.tsx");
  assert.match(layout, /const marley = marleyOn\(\)/);
  assert.match(src("src/components/nav.tsx"), /marley === null \? ITEMS/);
});

test("migration only adds columns and tables", () => {
  const sql = src("migrations/0004_marley.sql");
  assert.doesNotMatch(sql, /DROP|RENAME|ALTER TABLE "\w+" (?!ADD COLUMN)/i);
  for (const t of ["MarleySuggestion", "MarleyHeldSend", "MarleyActivity", "MarleyPreference", "MarleyTrustOffer", "MarleyDigest", "MarleyAsk", "MarleyStandingRequest", "MarleyAutomationOffer"]) {
    assert.match(sql, new RegExp(`CREATE TABLE "${t}"`));
  }
});
