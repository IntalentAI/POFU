"use client";
import { useActionState, useState } from "react";
import { ZOHO_DATE_FORMATS } from "@/lib/hrms/zoho-dates";

const ZOHO_DCS: [string, string][] = [
  ["com", "zoho.com (US)"], ["in", "zoho.in (India)"], ["eu", "zoho.eu (Europe)"], ["com.au", "zoho.com.au (Australia)"],
  ["jp", "zoho.jp (Japan)"], ["ca", "zohocloud.ca (Canada)"], ["sa", "zoho.sa (Saudi Arabia)"], ["com.cn", "zoho.com.cn (China)"],
];
import { addChannelEndpoint, createApiKey, inviteTeammate, saveHrmsConnection } from "../actions";

export function InviteForm({ canAddAdmins }: { canAddAdmins: boolean }) {
  const [state, action, pending] = useActionState(inviteTeammate, undefined);
  return (
    <form action={action} className="flex flex-wrap gap-2">
      <input name="name" placeholder="Name" required className="input w-40" />
      <input name="email" type="email" placeholder="Email" required className="input min-w-52 flex-1" />
      <select name="role" className="input w-40">
        <option value="recruiter">Recruiter</option><option value="hiring_manager">Hiring manager</option>
        {canAddAdmins && <option value="admin">Admin</option>}
      </select>
      <button className="btn-secondary" disabled={pending}>Add</button>
      {state?.error && <p className="w-full text-sm text-red-600">{state.error}</p>}
      {state?.ok && <p className="w-full text-sm text-emerald-700">{state.ok}</p>}
    </form>
  );
}

export function ApiKeyForm() {
  const [state, action, pending] = useActionState(createApiKey, undefined);
  return (
    <form action={action} className="flex flex-wrap gap-2">
      <input name="name" placeholder="Key name, e.g. Greenhouse integration" className="input min-w-64 flex-1" />
      <button className="btn-secondary" disabled={pending}>Create API key</button>
      {state?.error && <p className="w-full text-sm text-red-600">{state.error}</p>}
      {state?.ok && (
        <div className="w-full rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm">
          Copy this key now — it won&apos;t be shown again:<br /><code className="break-all font-mono text-xs">{state.ok}</code>
        </div>
      )}
    </form>
  );
}

export function ChannelEndpointForm() {
  const [state, action, pending] = useActionState(addChannelEndpoint, undefined);
  return (
    <form action={action} className="flex flex-wrap gap-2">
      <select name="channel" className="input w-36"><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option><option value="email">Email</option></select>
      <input name="address" required placeholder="+14155550100, Meta phone number ID, joining@acme.com or @acme.com" className="input min-w-64 flex-1" />
      <button className="btn-secondary" disabled={pending}>Add</button>
      {state?.error && <p className="w-full text-sm text-red-600">{state.error}</p>}
    </form>
  );
}

type Hrms = { provider: string; enabled: boolean; hasCredentials: boolean; settings: Record<string, unknown>; lastSyncAt: string | null; lastError: string | null } | null;

export function HrmsForm({ current, available }: { current: Hrms; available: boolean }) {
  const [state, action, pending] = useActionState(saveHrmsConnection, undefined);
  const [provider, setProvider] = useState(current?.provider ?? "bamboohr");
  const s = current?.settings ?? {};
  const v = (k: string) => (typeof s[k] === "string" ? (s[k] as string) : "");
  const is = (...p: string[]) => p.includes(provider);
  return (
    <form action={action} className="grid gap-2 sm:grid-cols-2">
      <div><label className="label">HRMS</label>
        <select name="provider" value={provider} onChange={(e) => setProvider(e.target.value)} className="input">
          <option value="bamboohr">BambooHR</option><option value="keka">Keka</option><option value="hibob">HiBob</option>
          <option value="zoho_people">Zoho People</option><option value="personio">Personio</option><option value="peoplestrong">PeopleStrong</option>
        </select>
      </div>
      {is("bamboohr", "keka", "peoplestrong") && (
        <div><label className="label">Company subdomain</label><input name="subdomain" defaultValue={v("subdomain")} placeholder="acme" className="input" /></div>
      )}
      {is("keka", "hibob") && (
        <div><label className="label">Environment (Keka host, or HiBob sandbox)</label><input name="environment" defaultValue={v("environment")} placeholder="keka · sandbox" className="input" /></div>
      )}
      {is("zoho_people") && (
        <>
          <div><label className="label">Zoho data centre</label>
            <select name="environment" defaultValue={v("environment") || "com"} className="input">
              {ZOHO_DCS.map(([dc, name]) => <option key={dc} value={dc}>{name}</option>)}
            </select>
          </div>
          <div><label className="label">Form link name</label><input name="formLinkName" defaultValue={v("formLinkName")} placeholder="employee" className="input" /></div>
          <div><label className="label">Employee ID prefix (blank if Zoho numbers employees)</label><input name="employeeIdPrefix" defaultValue={v("employeeIdPrefix")} placeholder="NJ-" className="input" /></div>
          <div><label className="label">Organisation date format</label>
            <select name="dateFormat" defaultValue={v("dateFormat") || "dd-MMM-yyyy"} className="input">
              {ZOHO_DATE_FORMATS.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </div>
        </>
      )}
      {is("hibob") && (
        <div><label className="label">Default site</label><input name="defaultSite" defaultValue={v("defaultSite")} placeholder="New York" className="input" /></div>
      )}
      {is("peoplestrong") && (
        <>
          <div><label className="label">Inbound integration name (from PeopleStrong)</label><input name="inboundIntegration" defaultValue={v("inboundIntegration")} className="input" /></div>
          <div><label className="label">Outbound integration to read start dates (optional)</label><input name="readBackIntegration" defaultValue={v("readBackIntegration")} placeholder="Employee Basic Detail Data" className="input" /></div>
        </>
      )}
      <div><label className="label">Create the new-joiner record</label>
        <select name="pushOn" defaultValue={v("pushOn") || "ready_for_onboarding"} className="input">
          <option value="ready_for_onboarding">When all documents are verified</option><option value="enrolled">On enrolment</option>
        </select>
      </div>
      <div><label className="label">When the HRMS start date changes</label>
        <select name="startDateChanges" defaultValue={v("startDateChanges") || "flag"} className="input">
          <option value="flag">Raise it to the recruiter</option><option value="apply">Update the joining date</option>
        </select>
      </div>
      <div className="sm:col-span-2 mt-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">
        Credentials {current?.hasCredentials && current.provider === provider ? "(saved; leave blank to keep)" : ""}
      </div>
      {is("bamboohr", "keka", "peoplestrong") && <input name="apiKey" type="password" autoComplete="off" placeholder="API key" className="input" />}
      {is("keka", "zoho_people", "personio", "peoplestrong") && (
        <>
          <input name="clientId" autoComplete="off" placeholder="Client ID" className="input" />
          <input name="clientSecret" type="password" autoComplete="off" placeholder="Client secret" className="input" />
        </>
      )}
      {is("zoho_people") && <input name="refreshToken" type="password" autoComplete="off" placeholder="Refresh token" className="input" />}
      {is("hibob") && (
        <>
          <input name="serviceUserId" autoComplete="off" placeholder="Service user ID" className="input" />
          <input name="token" type="password" autoComplete="off" placeholder="Service user token" className="input" />
        </>
      )}
      {is("bamboohr", "zoho_people") && (
        <label className="flex items-center gap-2 text-xs text-zinc-600 sm:col-span-2"><input type="checkbox" name="omitListFields" defaultChecked={Boolean(s.omitListFields)} /> Don&apos;t send department/location</label>
      )}
      <label className="flex items-center gap-2 text-xs text-zinc-600 sm:col-span-2">
        <input type="checkbox" name="enabled" defaultChecked={current?.enabled} disabled={!available} /> Connection on
        {!available && <span className="text-amber-700">(HRMS connectors are switched off for this deployment)</span>}
      </label>
      {current?.lastError && <p className="text-xs text-red-600 sm:col-span-2">Last error: {current.lastError}</p>}
      {state?.error && <p className="text-sm text-red-600 sm:col-span-2">{state.error}</p>}
      {state?.ok && <p className="text-sm text-emerald-700 sm:col-span-2">{state.ok}</p>}
      <div className="flex justify-end sm:col-span-2"><button className="btn-secondary" disabled={pending}>Save HRMS connection</button></div>
    </form>
  );
}
