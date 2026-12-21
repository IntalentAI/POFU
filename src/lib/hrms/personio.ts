import { dateOnly, expectOk, HrmsError, tokenCache, type Fetch, type HrmsConnector, type HrmsCredentials, type HrmsSettings, type NewJoiner } from "./types";

// Personio (https://developer.personio.de, API v2): the admin creates API credentials in
// Personio (Settings → Integrations → API credentials) with the persons read and write
// scopes. We exchange client id and secret at POST /v2/auth/token (grant_type=client_credentials)
// for a bearer token, then:
//   create: POST /v2/persons with one employment (status ONBOARDING); the person id is `id`
//   update: GET /v2/persons/{id}/employments, then PATCH …/employments/{employmentId}
//   read:   GET /v2/persons/{id}/employments → employment_start_date
// We keep the person id; the employment is looked up each time.
// To confirm on a real account (see README):
//  - department and office need Personio ids (org_units / office), not names, so they aren't
//    sent; phone has no field on the v2 person (only a custom attribute), so it isn't sent;
//  - that status ONBOARDING is accepted on create for the customer's setup;
//  - which employment to use when a person has several (we prefer ONBOARDING, then the first).

const BASE = "https://api.personio.de/v2";

export function personioPayload(j: NewJoiner) {
  return {
    first_name: j.firstName, last_name: j.lastName || "-",
    ...(j.email ? { email: j.email } : {}),
    employments: [{ employment_start_date: j.joiningDate, status: "ONBOARDING", position: { title: j.position } }],
  };
}

type Employment = { id?: string | number; status?: string; employment_start_date?: string };

function pickEmployment(json: unknown): Employment | null {
  const j = json as { _data?: Employment[]; data?: Employment[] } | Employment[] | null;
  const list = Array.isArray(j) ? j : j?._data ?? j?.data ?? [];
  return list.find((e) => e.status === "ONBOARDING") ?? list[0] ?? null;
}

export function personio(_settings: HrmsSettings, creds: HrmsCredentials, fetchImpl: Fetch = fetch): HrmsConnector {
  if (!creds.clientId || !creds.clientSecret) throw new HrmsError("personio", 0, "client id and client secret are required");

  const auth = tokenCache(async () => {
    const res = await fetchImpl(`${BASE}/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: creds.clientId!, client_secret: creds.clientSecret! }).toString(),
    });
    await expectOk("personio", res, "Token request");
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) throw new HrmsError("personio", res.status, "no access token in the response");
    return { value: json.access_token, expiresInSec: json.expires_in };
  });
  const headers = async () => ({ Authorization: `Bearer ${await auth()}`, Accept: "application/json", "Content-Type": "application/json" });

  async function employment(personId: string) {
    const res = await fetchImpl(`${BASE}/persons/${encodeURIComponent(personId)}/employments`, { headers: await headers() });
    await expectOk("personio", res, "List employments");
    return pickEmployment(await res.json());
  }

  return {
    provider: "personio",
    async upsertNewJoiner(j, existingId) {
      if (existingId) {
        const emp = await employment(existingId);
        if (emp?.id === undefined) throw new HrmsError("personio", 0, "the person has no employment to update");
        const res = await fetchImpl(`${BASE}/persons/${encodeURIComponent(existingId)}/employments/${encodeURIComponent(String(emp.id))}`, {
          method: "PATCH", headers: await headers(),
          body: JSON.stringify({ employment_start_date: j.joiningDate, position: { title: j.position } }),
        });
        await expectOk("personio", res, "Update employment");
        return { id: existingId };
      }
      const res = await fetchImpl(`${BASE}/persons`, { method: "POST", headers: await headers(), body: JSON.stringify(personioPayload(j)) });
      await expectOk("personio", res, "Create person");
      const json = (await res.json().catch(() => null)) as { id?: unknown; data?: { id?: unknown } } | null;
      const id = json?.id ?? json?.data?.id;
      if (typeof id !== "string" && typeof id !== "number") throw new HrmsError("personio", res.status, "no person id in the response");
      return { id: String(id) };
    },
    async getStartDate(id) {
      return dateOnly((await employment(id))?.employment_start_date);
    },
  };
}
