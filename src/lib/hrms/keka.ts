import { dateOnly, expectOk, HrmsError, type Fetch, type HrmsConnector, type HrmsCredentials, type HrmsSettings, type NewJoiner } from "./types";

// Keka (https://developers.keka.com): new joiners are "preboarding candidates" in Keka Hire.
// POST /api/v1/hire/preboarding/candidates creates one, PUT .../candidates/{id} updates it.
// Assumptions to confirm against the customer's Keka tenant (documented in the README):
//  - access tokens come from https://login.{env}.com/connect/token with
//    grant_type=kekaapi, scope=kekaapi, client_id, client_secret and api_key;
//  - GET .../candidates/{id} returns the candidate with expectedDateOfJoining;
//  - the create response carries the new id as `id` or `data.id` (or `data` as a string).

export function splitPhone(phone: string | null): { countryCode?: string; mobileNumber?: string } {
  if (!phone) return {};
  const digits = phone.replace(/\D/g, "");
  if (phone.trim().startsWith("+") && digits.length > 10) return { countryCode: `+${digits.slice(0, digits.length - 10)}`, mobileNumber: digits.slice(-10) };
  return { mobileNumber: digits };
}

export function kekaPayload(j: NewJoiner) {
  return {
    firstName: j.firstName, lastName: j.lastName || null, email: j.email, ...splitPhone(j.phone),
    jobtitle: j.position, department: j.department, workLocation: j.location,
    expectedDateOfJoining: `${j.joiningDate}T00:00:00Z`,
  };
}

function idFrom(json: unknown): string | null {
  const j = json as { id?: unknown; data?: unknown } | null;
  if (!j) return null;
  if (typeof j.id === "string" || typeof j.id === "number") return String(j.id);
  if (typeof j.data === "string") return j.data;
  const d = j.data as { id?: unknown } | undefined;
  return d && (typeof d.id === "string" || typeof d.id === "number") ? String(d.id) : null;
}

export function keka(settings: HrmsSettings, creds: HrmsCredentials, fetchImpl: Fetch = fetch): HrmsConnector {
  if (!settings.subdomain || !creds.clientId || !creds.clientSecret || !creds.apiKey) {
    throw new HrmsError("keka", 0, "company, client id, client secret and API key are required");
  }
  const env = (settings.environment || "keka").replace(/[^a-z0-9-]/gi, "");
  const base = `https://${encodeURIComponent(settings.subdomain)}.${env}.com/api/v1/hire/preboarding/candidates`;
  let token: { value: string; exp: number } | null = null;

  async function auth() {
    if (token && token.exp > Date.now() + 60_000) return token.value;
    const res = await fetchImpl(`https://login.${env}.com/connect/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "kekaapi", scope: "kekaapi", client_id: creds.clientId!, client_secret: creds.clientSecret!, api_key: creds.apiKey! }).toString(),
    });
    await expectOk("keka", res, "Token request");
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) throw new HrmsError("keka", res.status, "no access token in the response");
    token = { value: json.access_token, exp: Date.now() + (json.expires_in ?? 3600) * 1000 };
    return token.value;
  }
  const headers = async () => ({ Authorization: `Bearer ${await auth()}`, Accept: "application/json", "Content-Type": "application/json" });

  return {
    provider: "keka",
    async upsertNewJoiner(j, existingId) {
      const url = existingId ? `${base}/${encodeURIComponent(existingId)}` : base;
      const res = await fetchImpl(url, { method: existingId ? "PUT" : "POST", headers: await headers(), body: JSON.stringify(kekaPayload(j)) });
      await expectOk("keka", res, existingId ? "Update preboarding candidate" : "Add preboarding candidate");
      if (existingId) return { id: existingId };
      const id = idFrom(await res.json().catch(() => null));
      if (!id) throw new HrmsError("keka", res.status, "no candidate id in the response");
      return { id };
    },
    async getStartDate(id) {
      const res = await fetchImpl(`${base}/${encodeURIComponent(id)}`, { headers: await headers() });
      await expectOk("keka", res, "Get preboarding candidate");
      const json = (await res.json()) as { expectedDateOfJoining?: string; data?: { expectedDateOfJoining?: string } };
      return dateOnly(json.data?.expectedDateOfJoining ?? json.expectedDateOfJoining);
    },
  };
}
