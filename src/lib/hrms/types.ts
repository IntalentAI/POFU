// HRMS connectors: create/update the new-joiner record in the employer's HRMS and read
// back start-date changes. Each connector takes `fetch` as a parameter so tests can use fakes.

export const HRMS_PROVIDERS = ["bamboohr", "keka", "hibob", "zoho_people", "personio", "peoplestrong"] as const;
export type HrmsProvider = (typeof HRMS_PROVIDERS)[number];

export const HRMS_LABEL: Record<HrmsProvider, string> = {
  bamboohr: "BambooHR", keka: "Keka", hibob: "HiBob", zoho_people: "Zoho People", personio: "Personio", peoplestrong: "PeopleStrong",
};

export type NewJoiner = {
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  position: string;
  department: string | null;
  location: string | null;
  joiningDate: string; // YYYY-MM-DD
  /** Our own reference for the joiner (the candidate id); used only where an HRMS needs an id we choose. */
  ref?: string;
};

export type HrmsSettings = {
  /** BambooHR company subdomain, Keka company name (e.g. "acme" for acme.keka.com), PeopleStrong subdomain. */
  subdomain?: string;
  /** Keka: "keka" (default) or another environment host; HiBob: "production" | "sandbox";
   *  Zoho People: data centre ("com" default, "in", "eu", "com.au", "jp", "ca", "sa", "com.cn"). */
  environment?: string;
  /** Zoho People: form link name for new joiners ("employee" by default). */
  formLinkName?: string;
  /** Zoho People: prefix for the EmployeeID we send; blank = don't send one (Zoho auto-numbers). */
  employeeIdPrefix?: string;
  /** Zoho People: the organisation's date format for writes (default "dd-MMM-yyyy"). */
  dateFormat?: string;
  /** PeopleStrong: inbound integration name set up by PeopleStrong for new joiners. */
  inboundIntegration?: string;
  /** PeopleStrong: outbound integration to read start dates from; blank = no read-back. */
  readBackIntegration?: string;
  /** HiBob: site to use for new joiners when the candidate's location isn't a HiBob site. */
  defaultSite?: string;
  /** BambooHR, Zoho People: don't send department/location (list or lookup fields that must already exist). */
  omitListFields?: boolean;
  /** When to create the record: on enrolment or once all documents are verified (default). */
  pushOn?: "enrolled" | "ready_for_onboarding";
  /** What to do when the HRMS start date differs: raise it to the recruiter (default) or apply it. */
  startDateChanges?: "flag" | "apply";
};

export type HrmsCredentials = {
  apiKey?: string; // BambooHR API key; Keka API key; PeopleStrong apikey header
  clientId?: string; // Keka, Zoho People, Personio, PeopleStrong
  clientSecret?: string; // Keka, Zoho People, Personio, PeopleStrong
  refreshToken?: string; // Zoho People (OAuth refresh token)
  serviceUserId?: string; // HiBob
  token?: string; // HiBob service-user token
};

export interface HrmsConnector {
  readonly provider: HrmsProvider;
  /** Create the new-joiner record, or update it when `existingId` is given. Returns its id. */
  upsertNewJoiner(joiner: NewJoiner, existingId?: string | null): Promise<{ id: string }>;
  /** The start date (YYYY-MM-DD) the HRMS currently has, or null if none. */
  getStartDate(id: string): Promise<string | null>;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class HrmsError extends Error {
  constructor(public provider: HrmsProvider, public status: number, message: string) {
    super(`${HRMS_LABEL[provider]}: ${message}`);
    this.name = "HrmsError";
  }
}

export async function expectOk(provider: HrmsProvider, res: Response, what: string) {
  if (res.ok) return;
  const text = await res.text().catch(() => "");
  throw new HrmsError(provider, res.status, `${what} failed (${res.status})${text ? `: ${text.slice(0, 200)}` : ""}`);
}

export const dateOnly = (s: unknown): string | null => {
  if (typeof s !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m && m[1] !== "0000-00-00" ? m[1] : null;
};

/** A cached bearer token: `get()` fetches a new one when the last is within a minute of expiry. */
export function tokenCache(fetchToken: () => Promise<{ value: string; expiresInSec?: number }>, defaultSec = 3600) {
  let token: { value: string; exp: number } | null = null;
  return async function get() {
    if (token && token.exp > Date.now() + 60_000) return token.value;
    const t = await fetchToken();
    token = { value: t.value, exp: Date.now() + (t.expiresInSec ?? defaultSec) * 1000 };
    return token.value;
  };
}

export const basicAuth = (user: string, pass: string) => "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
