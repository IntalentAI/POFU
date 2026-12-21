import type { Candidate } from "@prisma/client";
import { db } from "../db";
import { daysBetween, fmtDate, parseDateOnly, toDateInput } from "../dates";
import { logEvent } from "../events";
import { FLAGS, flag } from "../flags";
import { createConnector, HRMS_LABEL, HRMS_PROVIDERS, type HrmsCredentials, type HrmsProvider, type HrmsSettings, type NewJoiner } from "./index";
import { decryptJson } from "./secrets";

// Runs HRMS connectors for a workspace. Everything here is a no-op unless
// HRMS_CONNECTORS_ENABLED is on and the workspace has enabled its connection, and
// failures are recorded but never interrupt the candidate's journey.

export const hrmsEnabled = () => flag(FLAGS.HRMS_CONNECTORS_ENABLED);

export function parseSettings(json: string): HrmsSettings {
  try { return JSON.parse(json) as HrmsSettings; } catch { return {}; }
}

async function activeConnection(orgId: string) {
  if (!hrmsEnabled()) return null;
  const conn = await db.hrmsConnection.findUnique({ where: { orgId } });
  if (!conn?.enabled || !conn.credentials || !(HRMS_PROVIDERS as readonly string[]).includes(conn.provider)) return null;
  const settings = parseSettings(conn.settings);
  const provider = conn.provider as HrmsProvider;
  const connector = createConnector(provider, settings, decryptJson<HrmsCredentials>(conn.credentials));
  return { conn, settings, provider, connector };
}

export function toNewJoiner(c: Pick<Candidate, "firstName" | "lastName" | "email" | "phone" | "position" | "department" | "location" | "joiningDate"> & { id?: string }): NewJoiner {
  return {
    firstName: c.firstName, lastName: c.lastName, email: c.email, phone: c.phone, position: c.position,
    department: c.department, location: c.location, joiningDate: toDateInput(c.joiningDate),
    ...(c.id ? { ref: c.id } : {}),
  };
}

async function recordError(connId: string, candidateId: string | null, provider: HrmsProvider, err: Error) {
  console.error(`[hrms:${provider}]`, err.message);
  await db.hrmsConnection.update({ where: { id: connId }, data: { lastError: err.message.slice(0, 500) } }).catch(() => null);
  if (candidateId) await logEvent(candidateId, "hrms_sync", `${HRMS_LABEL[provider]} sync failed: ${err.message.slice(0, 200)}`, "system");
}

/**
 * Create or update the candidate's new-joiner record. `trigger` says why: the record is
 * created only at the workspace's chosen point (enrolment or onboarding-ready); once it
 * exists, any trigger (e.g. a date change) updates it.
 */
export async function pushNewJoiner(candidateId: string, trigger: "enrolled" | "ready_for_onboarding" | "updated") {
  const c = await db.candidate.findUnique({ where: { id: candidateId } });
  if (!c || c.status !== "pre_joining") return null;
  const active = await activeConnection(c.orgId).catch((err: Error) => { console.error("[hrms]", err.message); return null; });
  if (!active) return null;
  const { conn, settings, provider, connector } = active;
  const linked = c.hrmsProvider === provider && c.hrmsEmployeeId ? c.hrmsEmployeeId : null;
  if (!linked && trigger !== (settings.pushOn ?? "ready_for_onboarding")) return null;
  try {
    const { id } = await connector.upsertNewJoiner(toNewJoiner(c), linked);
    await db.candidate.update({ where: { id: c.id }, data: { hrmsProvider: provider, hrmsEmployeeId: id, hrmsSyncedAt: new Date() } });
    await db.hrmsConnection.update({ where: { id: conn.id }, data: { lastSyncAt: new Date(), lastError: null } });
    await logEvent(c.id, "hrms_sync", `${linked ? "Updated" : "Created"} the new-joiner record in ${HRMS_LABEL[provider]}`, "system");
    return id;
  } catch (err) {
    await recordError(conn.id, c.id, provider, err as Error);
    return null;
  }
}

/** Decide what to do with a start date read from the HRMS. */
export function startDateDecision(current: Date, hrmsDate: string | null, mode: HrmsSettings["startDateChanges"]) {
  const d = hrmsDate ? parseDateOnly(hrmsDate) : null;
  if (!d || daysBetween(current, d) === 0) return { action: "none" as const };
  return { action: mode === "apply" ? ("apply" as const) : ("flag" as const), date: d };
}

/** Read start dates back from each enabled HRMS and act on changes (hourly sweep). */
export async function pullHrmsStartDates(now = new Date()) {
  if (!hrmsEnabled()) return { checked: 0, changed: 0 };
  const { changeJoiningDate, raiseConcern } = await import("../engine/actions");
  const conns = await db.hrmsConnection.findMany({ where: { enabled: true } });
  let checked = 0, changed = 0;
  for (const row of conns) {
    const active = await activeConnection(row.orgId).catch(() => null);
    if (!active) continue;
    const { conn, settings, provider, connector } = active;
    const org = await db.organization.findUniqueOrThrow({ where: { id: conn.orgId } });
    const candidates = await db.candidate.findMany({
      where: { orgId: conn.orgId, status: "pre_joining", hrmsProvider: provider, hrmsEmployeeId: { not: null } },
      take: 200,
    });
    for (const c of candidates) {
      checked++;
      try {
        const decision = startDateDecision(c.joiningDate, await connector.getStartDate(c.hrmsEmployeeId!), settings.startDateChanges);
        if (decision.action === "none") continue;
        changed++;
        if (decision.action === "apply") {
          await changeJoiningDate(c, org, decision.date, { actor: `${HRMS_LABEL[provider]} sync`, notify: false, reason: `Start date changed in ${HRMS_LABEL[provider]}` });
        } else {
          const seen = await db.concern.findFirst({ where: { candidateId: c.id, category: "joining_date_change", requestedDate: decision.date } });
          if (!seen) {
            await raiseConcern(c, "joining_date_change", `${HRMS_LABEL[provider]} shows a start date of ${fmtDate(decision.date)}; the joining date here is ${fmtDate(c.joiningDate)}`, { requestedDate: decision.date, actor: "system" });
          }
        }
      } catch (err) {
        await recordError(conn.id, c.id, provider, err as Error);
      }
    }
    await db.hrmsConnection.update({ where: { id: conn.id }, data: { lastSyncAt: now } }).catch(() => null);
  }
  return { checked, changed };
}
