import { basicAuth, dateOnly, HrmsError, tokenCache, type Fetch, type HrmsConnector, type HrmsCredentials, type HrmsSettings, type NewJoiner } from "./types";

// PeopleStrong (https://api-docs.peoplestrong.com): API access is granted per customer by
// PeopleStrong, which supplies a client id and secret, an API key and the integration names.
// The public documentation covers token generation and outbound (read) integrations only;
// inbound integrations (data pushed into PeopleStrong) are set up per customer.
//   token:  POST https://{subdomain}.peoplestrong.com/client-config/api/kong/generateToken
//           Basic client_id:client_secret, grant_type=client_credentials; the token lasts 5 minutes
//   calls:  Authorization: Bearer {token} and apikey: {api key}
//   create/update: POST /api/integrationframework/inbound?integrationName={inbound integration}
//   read (optional): POST /api/integrationframework/outbound?flag=3&integrationName={outbound}
//           → root.EmployeeMaster.EmployeeMasterData[].BasicDetails.BasicDetail.DateOfJoining
// Responses carry responseDetails.APIStatusCode ("RC2000" = processed; "EC…" = error),
// sometimes with a non-2xx HTTP status, so the body decides.
// To confirm on a real account with PeopleStrong's integrations team (see README):
//  - the inbound endpoint path and body shape for new joiners, and the integration name;
//  - the token field in the generateToken response (we accept access_token, token, accessToken);
//  - field names, taken from the outbound Employee Master Data: FirstName, LastName,
//    PersonalMaildID (sic), MobileNumber, DesignationName, OrgUnit1, WorksiteName, DateOfJoining (YYYY-MM-DD);
//  - which id the inbound response returns (we accept EmployeeCode, ApplicantID, EmployeeJoiningFormID,
//    id); without one we key the record by the joiner's email;
//  - whether reading an outbound integration moves a marker that other consumers rely on.
//    Read-back is therefore off unless an outbound integration name is set.

export function peoplestrongRecord(j: NewJoiner) {
  const r: Record<string, string> = { FirstName: j.firstName, LastName: j.lastName || "", DesignationName: j.position, DateOfJoining: j.joiningDate };
  if (j.email) r.PersonalMaildID = j.email;
  if (j.phone) r.MobileNumber = j.phone;
  if (j.department) r.OrgUnit1 = j.department;
  if (j.location) r.WorksiteName = j.location;
  return r;
}

type StatusBody = { responseDetails?: { APIStatusCode?: string; Message?: string; Description?: string } };

/** The PeopleStrong status code in a body, if any. */
function statusOf(json: unknown) {
  return (json as StatusBody | null)?.responseDetails ?? null;
}

const EMAIL_ID = "email:";

function idFrom(json: unknown): string | null {
  // Look for a known id field at the top level or one level down (e.g. data[0], result).
  const candidates: unknown[] = [json];
  const j = json as Record<string, unknown> | null;
  if (j && typeof j === "object") {
    for (const k of ["data", "result", "root", "response"]) {
      const v = j[k];
      if (Array.isArray(v)) candidates.push(v[0]); else if (v && typeof v === "object") candidates.push(v);
    }
  }
  for (const c of candidates) {
    if (!c || typeof c !== "object") continue;
    for (const k of ["EmployeeCode", "ApplicantID", "EmployeeJoiningFormID", "id", "Id"]) {
      const v = (c as Record<string, unknown>)[k];
      if ((typeof v === "string" && v.trim()) || typeof v === "number") return String(v);
    }
  }
  return null;
}

export function peoplestrong(settings: HrmsSettings, creds: HrmsCredentials, fetchImpl: Fetch = fetch): HrmsConnector {
  if (!settings.subdomain || !creds.clientId || !creds.clientSecret || !creds.apiKey) {
    throw new HrmsError("peoplestrong", 0, "subdomain, client id, client secret and API key are required");
  }
  if (!settings.inboundIntegration) throw new HrmsError("peoplestrong", 0, "the inbound integration name from PeopleStrong is required");
  const host = `https://${encodeURIComponent(settings.subdomain)}.peoplestrong.com`;
  const inbound = settings.inboundIntegration;

  const auth = tokenCache(async () => {
    const res = await fetchImpl(`${host}/client-config/api/kong/generateToken`, {
      method: "POST",
      headers: { Authorization: basicAuth(creds.clientId!, creds.clientSecret!), "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials" }).toString(),
    });
    const json = (await res.json().catch(() => null)) as { access_token?: string; token?: string; accessToken?: string; expires_in?: number; data?: { access_token?: string } } | null;
    if (!res.ok) throw new HrmsError("peoplestrong", res.status, `Token request failed (${res.status})`);
    const value = json?.access_token ?? json?.token ?? json?.accessToken ?? json?.data?.access_token;
    if (!value) throw new HrmsError("peoplestrong", res.status, "no access token in the response");
    return { value, expiresInSec: json?.expires_in ?? 300 };
  }, 300);

  async function post(path: string, body: unknown, what: string) {
    const res = await fetchImpl(`${host}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await auth()}`, apikey: creds.apiKey!, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text().catch(() => "");
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    const st = statusOf(json);
    const code = st?.APIStatusCode;
    const processed = code ? code.startsWith("RC2") : res.ok;
    if (!processed) {
      const detail = st ? [code, st.Description || st.Message].filter(Boolean).join(" ") : text.slice(0, 200);
      throw new HrmsError("peoplestrong", res.status, `${what} failed (${res.status})${detail ? `: ${detail}` : ""}`);
    }
    return { res, json };
  }

  const inboundPath = `/api/integrationframework/inbound?integrationName=${encodeURIComponent(inbound)}`;

  return {
    provider: "peoplestrong",
    async upsertNewJoiner(j, existingId) {
      const record: Record<string, string> = { Action: existingId ? "Update" : "Create", ...peoplestrongRecord(j) };
      if (existingId && !existingId.startsWith(EMAIL_ID)) record.EmployeeCode = existingId;
      const { res, json } = await post(inboundPath, { integrationMasterName: inbound, data: [record] }, existingId ? "Update new joiner" : "Add new joiner");
      if (existingId) return { id: existingId };
      const id = idFrom(json);
      if (id) return { id };
      if (j.email) return { id: `${EMAIL_ID}${j.email.toLowerCase()}` };
      throw new HrmsError("peoplestrong", res.status, "no id in the response and no email to match the record by");
    },
    async getStartDate(id) {
      const outbound = settings.readBackIntegration;
      if (!outbound) return null;
      const { json } = await post(`/api/integrationframework/outbound?flag=3&integrationName=${encodeURIComponent(outbound)}`, { integrationMasterName: outbound, startFromTop: true }, "Read employees");
      const rows = ((json as { root?: { EmployeeMaster?: { EmployeeMasterData?: unknown[] } } })?.root?.EmployeeMaster?.EmployeeMasterData ?? []) as Record<string, unknown>[];
      const byEmail = id.startsWith(EMAIL_ID) ? id.slice(EMAIL_ID.length) : null;
      for (const row of rows) {
        const raw = (row.BasicDetails as { BasicDetail?: unknown } | undefined)?.BasicDetail ?? row;
        const b = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | undefined;
        if (!b) continue;
        const match = byEmail
          ? [b.PersonalMaildID, b.PersonalMailID, b.OfficialMailID].some((e) => typeof e === "string" && e.toLowerCase() === byEmail)
          : [b.EmployeeCode, b.ApplicantID, b.EmployeeJoiningFormID].some((v) => v !== undefined && String(v) === id);
        if (match) return dateOnly(b.DateOfJoining);
      }
      return null; // not in this page of recent changes: nothing to compare
    },
  };
}
