import { basicAuth, dateOnly, expectOk, HrmsError, type Fetch, type HrmsConnector, type HrmsCredentials, type HrmsSettings, type NewJoiner } from "./types";

// BambooHR (https://documentation.bamboohr.com): HTTP Basic auth with the API key as the
// user name and any password; employees are created with POST /v1/employees/ (the new id
// comes back in the Location header), updated with POST /v1/employees/{id}/, and read
// with GET /v1/employees/{id}/?fields=hireDate.

export function bambooPayload(j: NewJoiner, settings: HrmsSettings) {
  const body: Record<string, string> = { firstName: j.firstName, lastName: j.lastName || "-", jobTitle: j.position, hireDate: j.joiningDate };
  if (j.email) body.workEmail = j.email;
  if (j.phone) body.mobilePhone = j.phone;
  if (!settings.omitListFields) {
    if (j.department) body.department = j.department;
    if (j.location) body.location = j.location;
  }
  return body;
}

export function bambooHr(settings: HrmsSettings, creds: HrmsCredentials, fetchImpl: Fetch = fetch): HrmsConnector {
  if (!settings.subdomain || !creds.apiKey) throw new HrmsError("bamboohr", 0, "subdomain and API key are required");
  const base = `https://api.bamboohr.com/api/gateway.php/${encodeURIComponent(settings.subdomain)}/v1`;
  const headers = { Authorization: basicAuth(creds.apiKey, "x"), Accept: "application/json", "Content-Type": "application/json" };
  return {
    provider: "bamboohr",
    async upsertNewJoiner(j, existingId) {
      const url = existingId ? `${base}/employees/${encodeURIComponent(existingId)}/` : `${base}/employees/`;
      const res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(bambooPayload(j, settings)) });
      await expectOk("bamboohr", res, existingId ? "Update employee" : "Add employee");
      if (existingId) return { id: existingId };
      const id = /\/employees\/(\d+)\/?$/.exec(res.headers.get("location") ?? "")?.[1];
      if (!id) throw new HrmsError("bamboohr", res.status, "no employee id in the response");
      return { id };
    },
    async getStartDate(id) {
      const res = await fetchImpl(`${base}/employees/${encodeURIComponent(id)}/?fields=hireDate`, { headers });
      await expectOk("bamboohr", res, "Get employee");
      return dateOnly(((await res.json()) as { hireDate?: string }).hireDate);
    },
  };
}
