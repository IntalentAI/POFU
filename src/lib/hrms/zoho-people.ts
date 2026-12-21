import { parseZohoDate, zohoDate } from "./zoho-dates";
import { expectOk, HrmsError, tokenCache, type Fetch, type HrmsConnector, type HrmsCredentials, type HrmsSettings, type NewJoiner } from "./types";

// Zoho People (https://www.zoho.com/people/api/): OAuth 2.0. The admin creates a Self Client
// in the Zoho API Console for their data centre and generates a refresh token with the
// scopes ZOHOPEOPLE.forms.CREATE, ZOHOPEOPLE.forms.UPDATE and ZOHOPEOPLE.forms.READ.
// We exchange it at https://accounts.zoho.{dc}/oauth/v2/token (grant_type=refresh_token)
// and call the forms API on https://people.zoho.{dc}:
//   create: POST /people/api/forms/json/{form}/insertRecord   (inputData = JSON, id in response.result.pkId)
//   update: POST /people/api/forms/json/{form}/updateRecord   (recordId + inputData)
//   read:   GET  /people/api/forms/{form}/getDataByID?recordId=…  (response.result[0].Dateofjoining, "21-Jan-2020")
// Zoho answers HTTP 200 with response.status = 1 on errors, so the body is checked too.
// To confirm on a real account (see README):
//  - the path prefix: some Zoho samples use /api/forms/… without /people;
//  - field label names on the customer's employee form (FirstName, LastName, EmailID, Mobile,
//    Designation, Department, LocationName, Dateofjoining, EmployeeID); Designation,
//    Department and Location are lookups on many forms and may need their ids or be left out;
//  - EmployeeID is mandatory unless the organisation auto-numbers employees (set a prefix);
//  - the organisation's date format for writes (default dd-MMM-yyyy, configurable);
//  - isNonUser=true adds an employee profile without sending the joiner a Zoho invitation.

/** Data centre → domain suffix. Only these hosts are ever called. */
const DATA_CENTRES: Record<string, { accounts: string; people: string }> = {
  com: { accounts: "accounts.zoho.com", people: "people.zoho.com" },
  in: { accounts: "accounts.zoho.in", people: "people.zoho.in" },
  eu: { accounts: "accounts.zoho.eu", people: "people.zoho.eu" },
  "com.au": { accounts: "accounts.zoho.com.au", people: "people.zoho.com.au" },
  jp: { accounts: "accounts.zoho.jp", people: "people.zoho.jp" },
  ca: { accounts: "accounts.zohocloud.ca", people: "people.zohocloud.ca" },
  sa: { accounts: "accounts.zoho.sa", people: "people.zoho.sa" },
  "com.cn": { accounts: "accounts.zoho.com.cn", people: "people.zoho.com.cn" },
};
export const ZOHO_DATA_CENTRES = Object.keys(DATA_CENTRES);

export function zohoPayload(j: NewJoiner, settings: HrmsSettings) {
  const body: Record<string, string> = {
    FirstName: j.firstName, LastName: j.lastName || "-", Designation: j.position,
    Dateofjoining: zohoDate(j.joiningDate, settings.dateFormat),
  };
  if (j.email) body.EmailID = j.email;
  if (j.phone) body.Mobile = j.phone;
  if (!settings.omitListFields) {
    if (j.department) body.Department = j.department;
    if (j.location) body.LocationName = j.location;
  }
  const prefix = settings.employeeIdPrefix?.trim();
  if (prefix && j.ref) body.EmployeeID = `${prefix}${j.ref.slice(-8).toUpperCase()}`;
  return body;
}

type ZohoEnvelope = { response?: { status?: number; message?: string; errors?: unknown; result?: unknown } };

function zohoFailure(json: ZohoEnvelope): string | null {
  const r = json.response;
  if (!r || r.status === undefined || r.status === 0) return null;
  const errs = Array.isArray(r.errors) ? r.errors : r.errors ? [r.errors] : [];
  const msgs = errs.map((e) => (e && typeof e === "object" ? String((e as { message?: unknown }).message ?? JSON.stringify(e)) : String(e)));
  return (msgs.join("; ") || r.message || "request failed").slice(0, 200);
}

export function zohoPeople(settings: HrmsSettings, creds: HrmsCredentials, fetchImpl: Fetch = fetch): HrmsConnector {
  if (!creds.clientId || !creds.clientSecret || !creds.refreshToken) {
    throw new HrmsError("zoho_people", 0, "client id, client secret and refresh token are required");
  }
  const dc = DATA_CENTRES[(settings.environment || "com").toLowerCase()];
  if (!dc) throw new HrmsError("zoho_people", 0, `unknown data centre (use one of ${ZOHO_DATA_CENTRES.join(", ")})`);
  const form = (settings.formLinkName || "employee").replace(/[^A-Za-z0-9_]/g, "");
  const base = `https://${dc.people}/people/api/forms`;

  const auth = tokenCache(async () => {
    const res = await fetchImpl(`https://${dc.accounts}/oauth/v2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: creds.refreshToken!, client_id: creds.clientId!, client_secret: creds.clientSecret! }).toString(),
    });
    await expectOk("zoho_people", res, "Token request");
    const json = (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
    if (!json.access_token) throw new HrmsError("zoho_people", res.status, `no access token in the response${json.error ? ` (${json.error})` : ""}`);
    return { value: json.access_token, expiresInSec: json.expires_in };
  });

  async function call(url: string, what: string, body?: URLSearchParams) {
    const res = await fetchImpl(url, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Zoho-oauthtoken ${await auth()}`, Accept: "application/json", ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
      ...(body ? { body: body.toString() } : {}),
    });
    await expectOk("zoho_people", res, what);
    const json = (await res.json().catch(() => ({}))) as ZohoEnvelope;
    const failure = zohoFailure(json);
    if (failure) throw new HrmsError("zoho_people", res.status, `${what} failed: ${failure}`);
    return { res, json };
  }

  return {
    provider: "zoho_people",
    async upsertNewJoiner(j, existingId) {
      if (existingId) {
        const inputData = { Dateofjoining: zohoDate(j.joiningDate, settings.dateFormat) };
        await call(`${base}/json/${form}/updateRecord`, "Update employee", new URLSearchParams({ recordId: existingId, inputData: JSON.stringify(inputData) }));
        return { id: existingId };
      }
      const { res, json } = await call(`${base}/json/${form}/insertRecord`, "Add employee", new URLSearchParams({ inputData: JSON.stringify(zohoPayload(j, settings)), isNonUser: "true" }));
      const result = json.response?.result as { pkId?: unknown } | { pkId?: unknown }[] | undefined;
      const pk = Array.isArray(result) ? result[0]?.pkId : result?.pkId;
      if (typeof pk !== "string" && typeof pk !== "number") throw new HrmsError("zoho_people", res.status, "no record id in the response");
      return { id: String(pk) };
    },
    async getStartDate(id) {
      const { json } = await call(`${base}/${form}/getDataByID?recordId=${encodeURIComponent(id)}`, "Read employee");
      const result = json.response?.result;
      const row = (Array.isArray(result) ? result[0] : result) as Record<string, unknown> | undefined;
      return parseZohoDate(row?.Dateofjoining ?? row?.DateOfJoining, settings.dateFormat);
    },
  };
}
