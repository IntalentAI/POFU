import { test } from "node:test";
import assert from "node:assert/strict";
import { createConnector, HRMS_LABEL, HRMS_PROVIDERS, type NewJoiner } from "../src/lib/hrms";
import { personioPayload } from "../src/lib/hrms/personio";
import { peoplestrongRecord } from "../src/lib/hrms/peoplestrong";
import { zohoPayload } from "../src/lib/hrms/zoho-people";
import { parseZohoDate, zohoDate } from "../src/lib/hrms/zoho-dates";
import { toNewJoiner } from "../src/lib/hrms/sync";

// Zoho People, Personio and PeopleStrong connectors against fake fetch responses only.

const joiner: NewJoiner = {
  firstName: "Priya", lastName: "Sharma", email: "priya@example.com", phone: "+91 98765 43210",
  position: "Data Analyst", department: "Analytics", location: "Bengaluru", joiningDate: "2027-01-04", ref: "cmabc123def456",
};

type Call = { url: string; method: string; headers: Record<string, string>; body: string };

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
const SENSITIVE = /salary|ctc|compensation|pay|bank|account|pan|aadhaar|passport|ssn|tax/i;

test("hrms: the three new providers are registered with labels", () => {
  for (const p of ["zoho_people", "personio", "peoplestrong"] as const) assert.ok(HRMS_PROVIDERS.includes(p));
  assert.equal(HRMS_LABEL.zoho_people, "Zoho People");
  assert.equal(HRMS_LABEL.personio, "Personio");
  assert.equal(HRMS_LABEL.peoplestrong, "PeopleStrong");
});

// ---- Zoho People ----

const zohoCreds = { clientId: "1000.CID", clientSecret: "zsecret", refreshToken: "1000.refresh" };

test("zoho people: refresh token → access token, insertRecord, updateRecord, getDataByID", async () => {
  const f = fakeFetch([
    json({ access_token: "1000.access", expires_in: 3600, api_domain: "https://www.zohoapis.in" }),
    json({ response: { result: { pkId: "759415000001352001", message: "Successfully Added" }, message: "Data added successfully", status: 0 } }),
    json({ response: { result: { pkId: "759415000001352001", message: "Successfully Updated" }, status: 0 } }),
    json({ response: { result: [{ FirstName: "Priya", Dateofjoining: "18-Jan-2027" }], message: "Data fetched successfully", status: 0 } }),
  ]);
  const c = createConnector("zoho_people", { environment: "in", employeeIdPrefix: "NJ-" }, zohoCreds, f.fn);
  assert.deepEqual(await c.upsertNewJoiner(joiner), { id: "759415000001352001" });

  assert.equal(f.calls[0].url, "https://accounts.zoho.in/oauth/v2/token");
  const tok = new URLSearchParams(f.calls[0].body);
  assert.equal(tok.get("grant_type"), "refresh_token");
  assert.equal(tok.get("refresh_token"), "1000.refresh");
  assert.equal(tok.get("client_id"), "1000.CID");

  assert.equal(f.calls[1].url, "https://people.zoho.in/people/api/forms/json/employee/insertRecord");
  assert.equal(f.calls[1].method, "POST");
  assert.equal(f.calls[1].headers.Authorization, "Zoho-oauthtoken 1000.access");
  const form = new URLSearchParams(f.calls[1].body);
  assert.equal(form.get("isNonUser"), "true", "no Zoho invitation is sent to the joiner");
  assert.deepEqual(JSON.parse(form.get("inputData")!), {
    FirstName: "Priya", LastName: "Sharma", Designation: "Data Analyst", Dateofjoining: "04-Jan-2027",
    EmailID: "priya@example.com", Mobile: "+91 98765 43210", Department: "Analytics", LocationName: "Bengaluru", EmployeeID: "NJ-23DEF456",
  });

  assert.deepEqual(await c.upsertNewJoiner({ ...joiner, joiningDate: "2027-01-11" }, "759415000001352001"), { id: "759415000001352001" });
  assert.equal(f.calls[2].url, "https://people.zoho.in/people/api/forms/json/employee/updateRecord");
  const upd = new URLSearchParams(f.calls[2].body);
  assert.equal(upd.get("recordId"), "759415000001352001");
  assert.deepEqual(JSON.parse(upd.get("inputData")!), { Dateofjoining: "11-Jan-2027" });

  assert.equal(await c.getStartDate("759415000001352001"), "2027-01-18");
  assert.equal(f.calls[3].method, "GET");
  assert.equal(f.calls[3].url, "https://people.zoho.in/people/api/forms/employee/getDataByID?recordId=759415000001352001");
  assert.equal(f.calls.filter((x) => x.url.includes("oauth/v2/token")).length, 1, "token is reused");
});

test("zoho people: payload options, form name, dates", () => {
  const p = zohoPayload({ ...joiner, phone: null, email: null }, { omitListFields: true, dateFormat: "dd/MM/yyyy" });
  assert.deepEqual(p, { FirstName: "Priya", LastName: "Sharma", Designation: "Data Analyst", Dateofjoining: "04/01/2027" });
  assert.equal("EmployeeID" in zohoPayload(joiner, {}), false, "no EmployeeID without a prefix (auto-numbering)");
  assert.doesNotMatch(Object.keys(zohoPayload(joiner, { employeeIdPrefix: "X" })).join(" "), SENSITIVE);
  assert.equal(zohoDate("2027-01-04"), "04-Jan-2027");
  assert.equal(zohoDate("2027-01-04", "MM/dd/yyyy"), "01/04/2027");
  assert.equal(parseZohoDate("21-Jan-2020"), "2020-01-21");
  assert.equal(parseZohoDate("2020-01-21"), "2020-01-21");
  assert.equal(parseZohoDate("05/02/2027", "dd/MM/yyyy"), "2027-02-05");
  assert.equal(parseZohoDate("05/02/2027", "MM/dd/yyyy"), "2027-05-02");
  assert.equal(parseZohoDate(""), null);
  assert.equal(parseZohoDate(undefined), null);
});

test("zoho people: custom form, Zoho-style errors in a 200 body, bad setup", async () => {
  const f = fakeFetch([
    json({ access_token: "a", expires_in: 3600 }),
    json({ response: { errors: { code: 7012, message: "Invalid value passed for EmployeeID" }, message: "Error occurred", status: 1 } }),
  ]);
  const c = createConnector("zoho_people", { formLinkName: "P_Candidate" }, zohoCreds, f.fn);
  await assert.rejects(c.upsertNewJoiner(joiner), /Zoho People: Add employee failed: Invalid value passed for EmployeeID/);
  assert.equal(f.calls[1].url, "https://people.zoho.com/people/api/forms/json/P_Candidate/insertRecord");

  const bad = fakeFetch([json({ error: "invalid_code" })]);
  await assert.rejects(createConnector("zoho_people", {}, zohoCreds, bad.fn).getStartDate("1"), /no access token in the response \(invalid_code\)/);
  const http = fakeFetch([json({ access_token: "a" }), () => new Response("rate limited", { status: 429 })]);
  await assert.rejects(createConnector("zoho_people", {}, zohoCreds, http.fn).getStartDate("1"), /Read employee failed \(429\)/);
  const noId = fakeFetch([json({ access_token: "a" }), json({ response: { result: {}, status: 0 } })]);
  await assert.rejects(createConnector("zoho_people", {}, zohoCreds, noId.fn).upsertNewJoiner(joiner), /no record id/);

  assert.throws(() => createConnector("zoho_people", {}, { clientId: "c", clientSecret: "s" }), /refresh token are required/);
  assert.throws(() => createConnector("zoho_people", { environment: "evil.example" }, zohoCreds), /unknown data centre/);
});

// ---- Personio ----

const personioCreds = { clientId: "papi-123", clientSecret: "psecret" };

test("personio: client credentials token, create person with employment, update and read the employment", async () => {
  const f = fakeFetch([
    json({ access_token: "ptok", expires_in: 86400, token_type: "Bearer" }),
    json({ id: "3003", employments: [{ id: "c85d978e-1104-4762-be94-c868525eef45" }] }, { status: 201 }),
    json({ _data: [{ id: "old-1", status: "INACTIVE", employment_start_date: "2020-01-01" }, { id: "c85d978e-1104-4762-be94-c868525eef45", status: "ONBOARDING", employment_start_date: "2027-01-04" }] }),
    () => new Response(null, { status: 204 }),
    json({ _data: [{ id: "c85d978e-1104-4762-be94-c868525eef45", status: "ONBOARDING", employment_start_date: "2027-02-01" }], _meta: {} }),
  ]);
  const c = createConnector("personio", {}, personioCreds, f.fn);
  assert.deepEqual(await c.upsertNewJoiner(joiner), { id: "3003" });
  assert.equal(f.calls[0].url, "https://api.personio.de/v2/auth/token");
  const tok = new URLSearchParams(f.calls[0].body);
  assert.equal(tok.get("grant_type"), "client_credentials");
  assert.equal(tok.get("client_id"), "papi-123");
  assert.equal(f.calls[1].url, "https://api.personio.de/v2/persons");
  assert.equal(f.calls[1].headers.Authorization, "Bearer ptok");
  assert.deepEqual(JSON.parse(f.calls[1].body), {
    first_name: "Priya", last_name: "Sharma", email: "priya@example.com",
    employments: [{ employment_start_date: "2027-01-04", status: "ONBOARDING", position: { title: "Data Analyst" } }],
  });

  assert.deepEqual(await c.upsertNewJoiner({ ...joiner, joiningDate: "2027-01-25" }, "3003"), { id: "3003" });
  assert.equal(f.calls[2].url, "https://api.personio.de/v2/persons/3003/employments");
  assert.equal(f.calls[3].method, "PATCH");
  assert.equal(f.calls[3].url, "https://api.personio.de/v2/persons/3003/employments/c85d978e-1104-4762-be94-c868525eef45", "the onboarding employment is updated");
  assert.deepEqual(JSON.parse(f.calls[3].body), { employment_start_date: "2027-01-25", position: { title: "Data Analyst" } });

  assert.equal(await c.getStartDate("3003"), "2027-02-01");
  assert.equal(f.calls.filter((x) => x.url.endsWith("/auth/token")).length, 1, "token is reused");
});

test("personio: payload basics only; errors surface", async () => {
  const p = personioPayload({ ...joiner, email: null });
  assert.equal("email" in p, false);
  assert.doesNotMatch(JSON.stringify(personioPayload(joiner)), /98765|Analytics|Bengaluru/, "phone, department and location need Personio ids/attributes and aren't sent");
  assert.doesNotMatch(JSON.stringify(personioPayload(joiner)), SENSITIVE);

  const dup = fakeFetch([json({ access_token: "t" }), json({ personio_trace_id: "x", errors: [{ title: "email must be unique" }] }, { status: 400 })]);
  await assert.rejects(createConnector("personio", {}, personioCreds, dup.fn).upsertNewJoiner(joiner), /Personio: Create person failed \(400\).*email must be unique/);
  const none = fakeFetch([json({ access_token: "t" }), json({ _data: [] })]);
  await assert.rejects(createConnector("personio", {}, personioCreds, none.fn).upsertNewJoiner(joiner, "3003"), /no employment to update/);
  const empty = fakeFetch([json({ access_token: "t" }), json({ _data: [] })]);
  assert.equal(await createConnector("personio", {}, personioCreds, empty.fn).getStartDate("3003"), null);
  const denied = fakeFetch([json({ error: "invalid_client" }, { status: 401 })]);
  await assert.rejects(createConnector("personio", {}, personioCreds, denied.fn).getStartDate("1"), /Token request failed \(401\)/);
  assert.throws(() => createConnector("personio", {}, { clientId: "c" }), /client id and client secret are required/);
});

// ---- PeopleStrong ----

const psCreds = { clientId: "client", clientSecret: "secret", apiKey: "ps-api-key" };
const psSettings = { subdomain: "acme", inboundIntegration: "New Joiner Data", readBackIntegration: "Employee Basic Detail Data" };
const ok = (extra: Record<string, unknown> = {}) => json({ ...extra, responseDetails: { Message: "Processed Successfully.", APIStatusCode: "RC2000", Description: "Processed Successfully." } });

test("peoplestrong: token, inbound create and update, outbound read-back", async () => {
  const f = fakeFetch([
    json({ access_token: "pst", expires_in: 300 }),
    ok({ data: [{ EmployeeCode: "60XXX1" }] }),
    ok(),
    ok({ isLoadComplete: true, root: { EmployeeMaster: { EmployeeMasterData: [
      { BasicDetails: { BasicDetail: { EmployeeCode: "11111", DateOfJoining: "2009-10-27" } } },
      { BasicDetails: { BasicDetail: { EmployeeCode: "60XXX1", DateOfJoining: "2027-01-18", EmploymentStatus: "Active" } } },
    ] } } }),
  ]);
  const c = createConnector("peoplestrong", psSettings, psCreds, f.fn);
  assert.deepEqual(await c.upsertNewJoiner(joiner), { id: "60XXX1" });
  assert.equal(f.calls[0].url, "https://acme.peoplestrong.com/client-config/api/kong/generateToken");
  assert.equal(f.calls[0].headers.Authorization, "Basic " + Buffer.from("client:secret").toString("base64"));
  assert.equal(new URLSearchParams(f.calls[0].body).get("grant_type"), "client_credentials");

  assert.equal(f.calls[1].url, "https://acme.peoplestrong.com/api/integrationframework/inbound?integrationName=New%20Joiner%20Data");
  assert.equal(f.calls[1].headers.Authorization, "Bearer pst");
  assert.equal(f.calls[1].headers.apikey, "ps-api-key");
  assert.deepEqual(JSON.parse(f.calls[1].body), {
    integrationMasterName: "New Joiner Data",
    data: [{ Action: "Create", FirstName: "Priya", LastName: "Sharma", DesignationName: "Data Analyst", DateOfJoining: "2027-01-04", PersonalMaildID: "priya@example.com", MobileNumber: "+91 98765 43210", OrgUnit1: "Analytics", WorksiteName: "Bengaluru" }],
  });

  await c.upsertNewJoiner({ ...joiner, joiningDate: "2027-01-11" }, "60XXX1");
  const upd = JSON.parse(f.calls[2].body).data[0];
  assert.equal(upd.Action, "Update");
  assert.equal(upd.EmployeeCode, "60XXX1");
  assert.equal(upd.DateOfJoining, "2027-01-11");

  assert.equal(await c.getStartDate("60XXX1"), "2027-01-18");
  assert.equal(f.calls[3].url, "https://acme.peoplestrong.com/api/integrationframework/outbound?flag=3&integrationName=Employee%20Basic%20Detail%20Data");
  assert.deepEqual(JSON.parse(f.calls[3].body), { integrationMasterName: "Employee Basic Detail Data", startFromTop: true });
  assert.equal(f.calls.filter((x) => x.url.includes("generateToken")).length, 1, "token is reused within its 5 minutes");
});

test("peoplestrong: no id in the response → keyed by email; read-back matches by email; read-back off by default", async () => {
  const f = fakeFetch([
    json({ token: "alt" }),
    ok(),
    ok({ root: { EmployeeMaster: { EmployeeMasterData: [{ BasicDetails: { BasicDetail: { PersonalMaildID: "PRIYA@example.com", DateOfJoining: "2027-01-04" } } }] } } }),
  ]);
  const c = createConnector("peoplestrong", psSettings, psCreds, f.fn);
  assert.deepEqual(await c.upsertNewJoiner(joiner), { id: "email:priya@example.com" });
  assert.equal(await c.getStartDate("email:priya@example.com"), "2027-01-04");
  assert.equal(f.calls[1].headers.Authorization, "Bearer alt", "accepts a `token` field");

  const off = fakeFetch([]);
  assert.equal(await createConnector("peoplestrong", { ...psSettings, readBackIntegration: undefined }, psCreds, off.fn).getStartDate("60XXX1"), null);
  assert.equal(off.calls.length, 0, "no outbound read unless configured");

  const missing = fakeFetch([json({ access_token: "t" }), ok({ root: { EmployeeMaster: { EmployeeMasterData: [] } } })]);
  assert.equal(await createConnector("peoplestrong", psSettings, psCreds, missing.fn).getStartDate("60XXX1"), null);
});

test("peoplestrong: status codes in the body decide; setup errors", async () => {
  const f = fakeFetch([json({ access_token: "t" }), json({ responseDetails: { APIStatusCode: "EC4005", Description: "Invalid integration name" } }, { status: 400 })]);
  await assert.rejects(createConnector("peoplestrong", psSettings, psCreds, f.fn).upsertNewJoiner(joiner), /PeopleStrong: Add new joiner failed \(400\): EC4005 Invalid integration name/);
  const okBody400 = fakeFetch([json({ access_token: "t" }), ok({ data: [{ ApplicantID: "A-9" }] })]);
  assert.deepEqual(await createConnector("peoplestrong", psSettings, psCreds, okBody400.fn).upsertNewJoiner(joiner), { id: "A-9" });
  const tok = fakeFetch([json({ message: "Unauthorized" }, { status: 401 })]);
  await assert.rejects(createConnector("peoplestrong", psSettings, psCreds, tok.fn).upsertNewJoiner(joiner), /Token request failed \(401\)/);
  const noEmail = fakeFetch([json({ access_token: "t" }), ok()]);
  await assert.rejects(createConnector("peoplestrong", psSettings, psCreds, noEmail.fn).upsertNewJoiner({ ...joiner, email: null }), /no id in the response/);
  assert.throws(() => createConnector("peoplestrong", { subdomain: "acme" }, psCreds), /inbound integration name/);
  assert.throws(() => createConnector("peoplestrong", psSettings, { clientId: "c", clientSecret: "s" }), /API key are required/);
  assert.doesNotMatch(Object.keys(peoplestrongRecord(joiner)).join(" "), SENSITIVE);
});

test("hrms: toNewJoiner passes the candidate id as the joiner reference", () => {
  const nj = toNewJoiner({ id: "cand_1", firstName: "A", lastName: "B", email: null, phone: null, position: "P", department: null, location: null, joiningDate: new Date("2027-01-04T00:00:00Z") });
  assert.equal(nj.ref, "cand_1");
  assert.equal(nj.joiningDate, "2027-01-04");
});
