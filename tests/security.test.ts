import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { endpointKeys, matchInbound, normaliseEndpoint, owningOrg, type ContactRow } from "../src/lib/inbound-routing";
import { stepScope } from "../src/lib/tenancy";
import { adminRefusal, inviteRefusal, isAdmin } from "../src/lib/roles";
import { twilioSignature, verifyInboundEmail, verifyMetaHandshake, verifyMetaSignature, verifyTwilio } from "../src/lib/security/webhook-verify";
import { isStrongToken, linkTokenState, newLinkToken, tokenWorthLookingUp } from "../src/lib/link-tokens";

const day = (s: string) => new Date(`${s}T00:00:00Z`);

// ---- Inbound matching stays inside one workspace ----

const rows: ContactRow[] = [
  { id: "a1", orgId: "acme", email: "sam@example.com", phone: "+91 98765 43210", offerAcceptedAt: day("2026-10-01") },
  { id: "b1", orgId: "beta", email: "sam@example.com", phone: "+1 (415) 555-0100", offerAcceptedAt: day("2026-11-01") },
  { id: "b2", orgId: "beta", email: "lee@example.com", phone: "+65 9876 5432", offerAcceptedAt: day("2026-11-02") },
  { id: "b3", orgId: "beta", email: "lee@example.com", phone: "+65 9876 5432", offerAcceptedAt: day("2026-12-01") },
];

test("inbound: an email shared by candidates in two workspaces is not attached", () => {
  const r = matchInbound(rows, { email: "Sam@Example.com" }, null);
  assert.equal(r.kind, "ambiguous");
});

test("inbound: the receiving address's workspace decides between them", () => {
  const r = matchInbound(rows, { email: "sam@example.com" }, "beta");
  assert.deepEqual(r, { kind: "match", candidateId: "b1", orgId: "beta" });
  const other = matchInbound(rows, { email: "lee@example.com" }, "acme");
  assert.equal(other.kind, "none", "never matches a candidate in another workspace");
});

test("inbound: a phone number matches exactly, latest offer wins within one workspace", () => {
  const r = matchInbound(rows, { phone: "whatsapp:+6598765432".replace("whatsapp:", "") }, null);
  assert.deepEqual(r, { kind: "match", candidateId: "b3", orgId: "beta" });
});

test("inbound: a partial number that fits several different numbers is held", () => {
  const twins: ContactRow[] = [
    { id: "x", orgId: "acme", email: null, phone: "+1 415 555 0100", offerAcceptedAt: day("2026-10-01") },
    { id: "y", orgId: "acme", email: null, phone: "+44 415 555 0100", offerAcceptedAt: day("2026-10-02") },
  ];
  assert.equal(matchInbound(twins, { phone: "4155550100" }, "acme").kind, "ambiguous");
  assert.equal(matchInbound(twins, { phone: "+14155550100" }, "acme").kind, "match");
});

test("inbound: endpoint normalisation and ownership", () => {
  assert.equal(normaliseEndpoint("whatsapp", "whatsapp:+1 (415) 555-0100"), "14155550100");
  assert.deepEqual(endpointKeys("email", "Joining <Joining@Acme.com>"), ["joining@acme.com", "@acme.com"]);
  assert.deepEqual(owningOrg([{ orgId: "acme" }, { orgId: "acme" }]), { orgId: "acme", conflict: false });
  assert.deepEqual(owningOrg([{ orgId: "acme" }, { orgId: "beta" }]), { orgId: null, conflict: true });
  assert.deepEqual(owningOrg([]), { orgId: null, conflict: false });
});

// ---- Campaign steps: edits and deletes only within the caller's workspace ----

/** Tiny evaluator for the nested-equality filters stepScope produces. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, v]) =>
    v && typeof v === "object" ? matches(row[k] as Record<string, unknown>, v as Record<string, unknown>) : row[k] === v,
  );
}

test("campaign steps: a step id from another workspace is not found", () => {
  const steps = [
    { id: "s1", campaignId: "c-acme", campaign: { orgId: "acme" } },
    { id: "s2", campaignId: "c-beta", campaign: { orgId: "beta" } },
  ];
  const find = (where: Record<string, unknown>) => steps.find((s) => matches(s, where)) ?? null;
  assert.equal(find(stepScope("acme", "c-acme", "s1"))?.id, "s1");
  assert.equal(find(stepScope("acme", "c-acme", "s2")), null, "step of another campaign/workspace");
  assert.equal(find(stepScope("acme", "c-beta", "s2")), null, "campaign of another workspace");
});

test("campaign steps: saveStep and deleteStep look the step up through stepScope", () => {
  const src = readFileSync(join(process.cwd(), "src/app/(app)/actions.ts"), "utf8");
  for (const fn of ["saveStep", "deleteStep"]) {
    const body = src.slice(src.indexOf(`export async function ${fn}`), src.indexOf("export async function", src.indexOf(`export async function ${fn}`) + 10));
    assert.match(body, /stepScope\(user\.orgId/, `${fn} must scope the step to the workspace`);
    assert.doesNotMatch(body, /where: \{ id: stepId \}/, `${fn} must not write by raw step id`);
  }
});

// ---- Roles ----

test("roles: only admins manage keys, webhooks, settings and admins", () => {
  const admin = { role: "admin" }, recruiter = { role: "recruiter" };
  assert.equal(isAdmin(admin), true);
  assert.equal(adminRefusal(admin, "manage_api_keys", {}), null);
  assert.match(adminRefusal(recruiter, "manage_api_keys", {}) ?? "", /Only workspace admins can create or revoke API keys/);
  assert.match(adminRefusal(recruiter, "workspace_settings", {}) ?? "", /Only workspace admins/);
  assert.equal(inviteRefusal(recruiter, "recruiter", {}), null);
  assert.match(inviteRefusal(recruiter, "admin", {}) ?? "", /add workspace admins/);
  assert.equal(inviteRefusal(admin, "admin", {}), null);
  assert.equal(inviteRefusal(admin, "owner", {}), "Choose a valid role.");
  assert.equal(adminRefusal(recruiter, "manage_webhooks", { LEGACY_OPEN_ADMIN_ACTIONS: "1" }), null, "temporary compatibility flag");
});

test("roles: admin-only server actions check the role", () => {
  const src = readFileSync(join(process.cwd(), "src/app/(app)/actions.ts"), "utf8");
  const body = (fn: string) => {
    const start = src.indexOf(`export async function ${fn}`);
    assert.ok(start >= 0, `${fn} exists`);
    const next = src.indexOf("export async function", start + 10);
    return src.slice(start, next < 0 ? undefined : next);
  };
  for (const fn of ["createApiKey", "deleteApiKey", "addWebhook", "deleteWebhook", "updateOrgSettings", "addChannelEndpoint", "deleteChannelEndpoint", "saveHrmsConnection", "resolveInboundReview"]) {
    assert.match(body(fn), /assertAdmin\(user|adminRefusal\(user/, `${fn} must check for an admin`);
  }
  assert.match(body("inviteTeammate"), /inviteRefusal\(user/);
});

// ---- Webhooks fail closed ----

test("webhooks: Meta signature is required and checked", () => {
  const raw = '{"entry":[]}';
  const sig = "sha256=" + crypto.createHmac("sha256", "app-secret").update(raw).digest("hex");
  assert.deepEqual(verifyMetaSignature(raw, sig, { WHATSAPP_APP_SECRET: "app-secret" }), { ok: true });
  assert.equal(verifyMetaSignature(raw, "sha256=bad", { WHATSAPP_APP_SECRET: "app-secret" }).ok, false);
  const missing = verifyMetaSignature(raw, sig, {});
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.status, 503);
  const p = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": "t" });
  assert.equal(verifyMetaHandshake(p, {}).ok, false, "no verify token configured");
  assert.equal(verifyMetaHandshake(p, { WHATSAPP_VERIFY_TOKEN: "t" }).ok, true);
});

test("webhooks: Twilio signature is required and checked", () => {
  const url = "https://pofu.example.com/api/webhooks/twilio";
  const params = new URLSearchParams({ From: "+14155550100", Body: "1", To: "+14155550000" });
  const good = twilioSignature(url, params, "tok");
  assert.equal(verifyTwilio(url, params, good, { TWILIO_AUTH_TOKEN: "tok" }).ok, true);
  assert.equal(verifyTwilio(url, params, "nope", { TWILIO_AUTH_TOKEN: "tok" }).ok, false);
  assert.equal(verifyTwilio(url, params, good, {}).ok, false, "no auth token: reject");
});

test("webhooks: local-only escape hatch never applies in production", () => {
  assert.equal(verifyTwilio("https://x", new URLSearchParams(), "", { WEBHOOK_ALLOW_UNVERIFIED: "1", NODE_ENV: "development" }).ok, true);
  assert.equal(verifyTwilio("https://x", new URLSearchParams(), "", { WEBHOOK_ALLOW_UNVERIFIED: "1", NODE_ENV: "production" }).ok, false);
});

test("webhooks: inbound email secret comes from a header, not the URL", () => {
  const env = { INBOUND_EMAIL_SECRET: "s3cret" };
  const url = "https://pofu.example.com/api/webhooks/email?secret=s3cret";
  assert.equal(verifyInboundEmail(new Headers({ "x-inbound-secret": "s3cret" }), "https://x/api/webhooks/email", env).ok, true);
  assert.equal(verifyInboundEmail(new Headers({ authorization: "Bearer s3cret" }), "https://x", env).ok, true);
  const basic = "Basic " + Buffer.from("inbound:s3cret").toString("base64");
  assert.equal(verifyInboundEmail(new Headers({ authorization: basic }), "https://x", env).ok, true);
  assert.equal(verifyInboundEmail(new Headers(), url, env).ok, false, "URL secret is off by default");
  assert.equal(verifyInboundEmail(new Headers(), url, { ...env, INBOUND_EMAIL_ALLOW_URL_SECRET: "1" }).ok, true);
  assert.equal(verifyInboundEmail(new Headers({ "x-inbound-secret": "wrong" }), "https://x", env).ok, false);
  assert.equal(verifyInboundEmail(new Headers({ "x-inbound-secret": "anything" }), "https://x", {}).ok, false, "no secret configured: reject");
});

// ---- Link tokens ----

test("links: new tokens are 32 random bytes in base64url", () => {
  const a = newLinkToken(), b = newLinkToken();
  assert.equal(a.length, 43);
  assert.match(a, /^[A-Za-z0-9_-]+$/);
  assert.notEqual(a, b);
  assert.equal(Buffer.from(a, "base64url").length, 32);
  assert.equal(isStrongToken(a), true);
});

test("links: expire after the joining date and can be revoked", () => {
  const t = newLinkToken();
  const joining = day("2026-12-01");
  const env = {};
  assert.equal(linkTokenState(t, { joiningDate: joining }, day("2026-12-20"), env), "ok");
  assert.equal(linkTokenState(t, { joiningDate: joining }, day("2027-01-01"), env), "expired", "default: 30 days after joining");
  assert.equal(linkTokenState(t, { joiningDate: joining }, day("2026-12-20"), { LINK_TOKEN_DAYS_AFTER_JOINING: "7" }), "expired");
  assert.equal(linkTokenState(t, { joiningDate: joining, revokedAt: day("2026-11-01") }, day("2026-11-02"), env), "revoked");
});

test("links: older cuid tokens only work behind the compatibility flag", () => {
  const legacy = "clx9w2k3h0000abcd1234efgh";
  assert.equal(tokenWorthLookingUp(legacy, {}), false);
  assert.equal(linkTokenState(legacy, { joiningDate: day("2026-12-01") }, day("2026-11-01"), {}), "legacy_disabled");
  assert.equal(tokenWorthLookingUp(legacy, { LEGACY_LINK_TOKENS: "1" }), true);
  assert.equal(linkTokenState(legacy, { joiningDate: day("2026-12-01") }, day("2026-11-01"), { LEGACY_LINK_TOKENS: "1" }), "ok");
  assert.equal(tokenWorthLookingUp("../../etc", { LEGACY_LINK_TOKENS: "1" }), false);
});

test("links: every portal and welcome route checks the token through link-access", () => {
  for (const f of ["j/[token]/page.tsx", "j/[token]/actions.ts", "j/[token]/upload/route.ts", "j/[token]/media/[id]/route.ts", "welcome/[token]/page.tsx", "welcome/[token]/submit/route.ts"]) {
    const src = readFileSync(join(process.cwd(), "src/app", f), "utf8");
    assert.match(src, /@\/lib\/link-access/, `${f} uses link-access`);
    assert.doesNotMatch(src, /findUnique\(\{ where: \{ (portalToken|token): token \} \}\)/, `${f} must not look tokens up directly`);
  }
});
