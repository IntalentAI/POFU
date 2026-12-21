// HRMS connectors: create/update the new-joiner record in the employer's HRMS and read
// back start-date changes. Each connector takes `fetch` as a parameter so tests can use fakes.

export const HRMS_PROVIDERS = ["bamboohr", "keka", "hibob"] as const;
export type HrmsProvider = (typeof HRMS_PROVIDERS)[number];

export const HRMS_LABEL: Record<HrmsProvider, string> = { bamboohr: "BambooHR", keka: "Keka", hibob: "HiBob" };

export type NewJoiner = {
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  position: string;
  department: string | null;
  location: string | null;
  joiningDate: string; // YYYY-MM-DD
};

export type HrmsSettings = {
  /** BambooHR company subdomain, Keka company name (e.g. "acme" for acme.keka.com). */
  subdomain?: string;
  /** Keka: "keka" (default) or another environment host; HiBob: "production" | "sandbox". */
  environment?: string;
  /** HiBob: site to use for new joiners when the candidate's location isn't a HiBob site. */
  defaultSite?: string;
  /** BambooHR: don't send department/location (list fields that must already exist in BambooHR). */
  omitListFields?: boolean;
  /** When to create the record: on enrolment or once all documents are verified (default). */
  pushOn?: "enrolled" | "ready_for_onboarding";
  /** What to do when the HRMS start date differs: raise it to the recruiter (default) or apply it. */
  startDateChanges?: "flag" | "apply";
};

export type HrmsCredentials = {
  apiKey?: string; // BambooHR API key; Keka API key
  clientId?: string; // Keka
  clientSecret?: string; // Keka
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

export const basicAuth = (user: string, pass: string) => "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
