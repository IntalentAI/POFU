import { test } from "node:test";
import assert from "node:assert/strict";
import { createConnector, type NewJoiner } from "../src/lib/hrms";
import { bambooPayload } from "../src/lib/hrms/bamboohr";
import { kekaPayload, splitPhone } from "../src/lib/hrms/keka";
import { hibobPayload } from "../src/lib/hrms/hibob";
import { decryptJson, encryptJson } from "../src/lib/hrms/secrets";
import { startDateDecision } from "../src/lib/hrms/sync";

const joiner: NewJoiner = {
  firstName: "Priya", lastName: "Sharma", email: "priya@example.com", phone: "+91 98765 43210",
  position: "Data Analyst", department: "Analytics", location: "Bengaluru", joiningDate: "2027-01-04",
};

type Call = { url: string; method: string; headers: Record<string, string>; body: string };

/** A fake fetch that records requests and answers from a list of canned responses. */
function fakeFetch(responses: (() => Response)[]) {
  const calls: Call[] = [];
  const fn = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: String(init.body ?? "") });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected request to ${url}`);
    return next();
  };
  return { fn, calls };
}
const json = (body: unknown, init: ResponseInit = {}) => () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });

test("bamboohr: creates the employee and reads the id from Location", async () => {
  const f = fakeFetch([() => new Response(null, { status: 201, headers: { location: "https://api.bamboohr.com/api/gateway.php/acme/v1/employees/321" } }), json({ hireDate: "2027-01-11" })]);
  const c = createConnector("bamboohr", { subdomain: "acme" }, { apiKey: "key" }, f.fn);
  assert.deepEqual(await c.upsertNewJoiner(joiner), { id: "321" });
  assert.equal(f.calls[0].url, "https://api.bamboohr.com/api/gateway.php/acme/v1/employees/");
  assert.equal(f.calls[0].method, "POST");
  assert.equal(f.calls[0].headers.Authorization, "Basic " + Buffer.from("key:x").toString("base64"));
  assert.deepEqual(JSON.parse(f.calls[0].body), { firstName: "Priya", lastName: "Sharma", jobTitle: "Data Analyst", hireDate: "2027-01-04", workEmail: "priya@example.com", mobilePhone: "+91 98765 43210", department: "Analytics", location: "Bengaluru" });
  assert.equal(await c.getStartDate("321"), "2027-01-11");
  assert.equal(f.calls[1].url, "https://api.bamboohr.com/api/gateway.php/acme/v1/employees/321/?fields=hireDate");
});

test("bamboohr: list fields can be left out; errors surface", async () => {
  assert.equal("department" in bambooPayload(joiner, { omitListFields: true }), false);
  const f = fakeFetch([() => new Response("bad field", { status: 400 })]);
  const c = createConnector("bamboohr", { subdomain: "acme" }, { apiKey: "key" }, f.fn);
  await assert.rejects(c.upsertNewJoiner(joiner), /BambooHR: Add employee failed \(400\)/);
  assert.throws(() => createConnector("bamboohr", {}, { apiKey: "k" }), /subdomain and API key are required/);
});

test("keka: gets a token, creates a preboarding candidate, updates and reads", async () => {
  const f = fakeFetch([json({ access_token: "tok", expires_in: 3600 }), json({ data: { id: "pb-9" } }), json({}), json({ data: { expectedDateOfJoining: "2027-01-18T00:00:00Z" } })]);
  const c = createConnector("keka", { subdomain: "acme" }, { clientId: "cid", clientSecret: "cs", apiKey: "ak" }, f.fn);
  assert.deepEqual(await c.upsertNewJoiner(joiner), { id: "pb-9" });
  assert.equal(f.calls[0].url, "https://login.keka.com/connect/token");
  assert.equal(new URLSearchParams(f.calls[0].body).get("grant_type"), "kekaapi");
  assert.equal(f.calls[1].url, "https://acme.keka.com/api/v1/hire/preboarding/candidates");
  assert.equal(f.calls[1].headers.Authorization, "Bearer tok");
  const body = JSON.parse(f.calls[1].body);
  assert.equal(body.expectedDateOfJoining, "2027-01-04T00:00:00Z");
  assert.equal(body.countryCode, "+91");
  assert.equal(body.mobileNumber, "9876543210");
  assert.equal(body.jobtitle, "Data Analyst");
  assert.deepEqual(await c.upsertNewJoiner(joiner, "pb-9"), { id: "pb-9" });
  assert.equal(f.calls[2].method, "PUT");
  assert.equal(f.calls[2].url, "https://acme.keka.com/api/v1/hire/preboarding/candidates/pb-9");
  assert.equal(await c.getStartDate("pb-9"), "2027-01-18");
  assert.equal(f.calls.filter((x) => x.url.includes("connect/token")).length, 1, "token is reused");
  assert.deepEqual(splitPhone("9876543210"), { mobileNumber: "9876543210" });
  assert.equal(kekaPayload({ ...joiner, phone: null }).mobileNumber, undefined);
});

test("hibob: creates with work.site and startDate, updates and reads back", async () => {
  const f = fakeFetch([json({ id: "3332883894" }), json({}), json({ work: { startDate: "2027-01-25" } })]);
  const c = createConnector("hibob", { defaultSite: "Singapore" }, { serviceUserId: "SERVICE-1", token: "t" }, f.fn);
  assert.deepEqual(await c.upsertNewJoiner({ ...joiner, location: null }), { id: "3332883894" });
  assert.equal(f.calls[0].url, "https://api.hibob.com/v1/people");
  assert.deepEqual(JSON.parse(f.calls[0].body), { firstName: "Priya", surname: "Sharma", email: "priya@example.com", work: { site: "Singapore", startDate: "2027-01-04", title: "Data Analyst", department: "Analytics" } });
  await c.upsertNewJoiner(joiner, "3332883894");
  assert.equal(f.calls[1].method, "PUT");
  assert.deepEqual(JSON.parse(f.calls[1].body), { work: { startDate: "2027-01-04" } });
  assert.equal(await c.getStartDate("3332883894"), "2027-01-25");
  assert.equal(hibobPayload(joiner, {}).work.site, "Bengaluru");
  const noEmail = createConnector("hibob", { defaultSite: "SG" }, { serviceUserId: "s", token: "t" }, fakeFetch([]).fn);
  await assert.rejects(noEmail.upsertNewJoiner({ ...joiner, email: null }), /email address is required/);
});

test("hrms: credentials are encrypted at rest", () => {
  const key = "k".repeat(40);
  const blob = encryptJson({ apiKey: "secret-key" }, key);
  assert.doesNotMatch(blob, /secret-key/);
  assert.deepEqual(decryptJson(blob, key), { apiKey: "secret-key" });
  assert.throws(() => decryptJson(blob, "x".repeat(40)));
  assert.throws(() => encryptJson({}, "short"), /CONNECTOR_SECRET_KEY/);
});

test("hrms: start-date changes are raised by default, applied only when configured", () => {
  const current = new Date("2027-01-04T00:00:00Z");
  assert.deepEqual(startDateDecision(current, "2027-01-04", undefined), { action: "none" });
  assert.deepEqual(startDateDecision(current, null, "apply"), { action: "none" });
  assert.equal(startDateDecision(current, "2027-01-11", undefined).action, "flag");
  assert.equal(startDateDecision(current, "2027-01-11", "apply").action, "apply");
});
