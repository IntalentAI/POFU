import { basicAuth, dateOnly, expectOk, HrmsError, type Fetch, type HrmsConnector, type HrmsCredentials, type HrmsSettings, type NewJoiner } from "./types";

// HiBob (https://apidocs.hibob.com): HTTP Basic auth with a service user's id and token.
// POST /v1/people creates an employee (firstName, surname, email, work.site and
// work.startDate are required) and returns its id. Assumptions to confirm on the tenant:
// PUT /v1/people/{id} updates work.startDate, and POST /v1/people/{id} with
// { fields: ["/work/startDate"] } reads it back.

export function hibobPayload(j: NewJoiner, settings: HrmsSettings) {
  return {
    firstName: j.firstName, surname: j.lastName || "-", email: j.email,
    work: {
      site: j.location || settings.defaultSite, startDate: j.joiningDate, title: j.position,
      ...(j.department ? { department: j.department } : {}),
    },
  };
}

export function hibob(settings: HrmsSettings, creds: HrmsCredentials, fetchImpl: Fetch = fetch): HrmsConnector {
  if (!creds.serviceUserId || !creds.token) throw new HrmsError("hibob", 0, "service user id and token are required");
  const base = settings.environment === "sandbox" ? "https://api.sandbox.hibob.com/v1" : "https://api.hibob.com/v1";
  const headers = { Authorization: basicAuth(creds.serviceUserId, creds.token), Accept: "application/json", "Content-Type": "application/json" };
  return {
    provider: "hibob",
    async upsertNewJoiner(j, existingId) {
      if (existingId) {
        const res = await fetchImpl(`${base}/people/${encodeURIComponent(existingId)}`, { method: "PUT", headers, body: JSON.stringify({ work: { startDate: j.joiningDate } }) });
        await expectOk("hibob", res, "Update employee");
        return { id: existingId };
      }
      const payload = hibobPayload(j, settings);
      if (!payload.email) throw new HrmsError("hibob", 0, "an email address is required to create an employee");
      if (!payload.work.site) throw new HrmsError("hibob", 0, "a site is required (set a default site)");
      const res = await fetchImpl(`${base}/people`, { method: "POST", headers, body: JSON.stringify(payload) });
      await expectOk("hibob", res, "Create employee");
      const id = ((await res.json()) as { id?: string | number }).id;
      if (id === undefined) throw new HrmsError("hibob", res.status, "no employee id in the response");
      return { id: String(id) };
    },
    async getStartDate(id) {
      const res = await fetchImpl(`${base}/people/${encodeURIComponent(id)}`, { method: "POST", headers, body: JSON.stringify({ fields: ["/work/startDate"], humanReadable: "REPLACE" }) });
      await expectOk("hibob", res, "Read employee");
      const json = (await res.json()) as { work?: { startDate?: string }; "/work/startDate"?: { value?: string } };
      return dateOnly(json.work?.startDate ?? json["/work/startDate"]?.value);
    },
  };
}
