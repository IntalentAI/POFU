// Marley's morning card. Non-urgent cards are held for one note per recruiter per working
// day at their local time (default 9:00, Monday to Friday); urgent ones interrupt at once
// (service.ts). In-app only in this build: the note is stored and shown at the top of the
// Marley feed; nothing is emailed.
import { featureOn } from "./config";
import { renderCard } from "./cards";
import { parseFacts } from "./facts";
import { getPrefs } from "./prefs";
import type { MarleyDb } from "./store";
import { json } from "./store";

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Local calendar date, weekday (0 = Sunday) and minutes past midnight in a time zone. */
export function localParts(d: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { dateKey: `${get("year")}-${get("month")}-${get("day")}`, weekday: WEEKDAY[get("weekday")] ?? 0, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

export function minutesOf(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m || 0);
}

/** A working day (Mon–Fri) in the recruiter's zone, at or after their note time, and no note yet today. */
export function isDigestDue(now: Date, timeZone: string, digestTime: string, hasNoteToday: boolean) {
  const l = localParts(now, timeZone);
  return l.weekday >= 1 && l.weekday <= 5 && l.minutes >= minutesOf(digestTime) && !hasNoteToday;
}

export function fmtTime(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m || 0).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

export type DigestGroup = { candidateId: string; name: string; lines: { suggestionId: string; title: string; why: string }[] };

/** Fixed wording: one line per joiner with the count, then each card's title. */
export function renderDigest(cards: { id: string; candidateId: string; kind: string; status: string; urgency: string; facts: unknown }[]) {
  const groups = new Map<string, DigestGroup>();
  for (const c of cards) {
    const card = renderCard(c);
    const name = parseFacts(c.facts)?.firstName ?? "A joiner";
    const g = groups.get(c.candidateId) ?? { candidateId: c.candidateId, name, lines: [] };
    g.lines.push({ suggestionId: c.id, title: card.title, why: card.why });
    groups.set(c.candidateId, g);
  }
  const list = [...groups.values()].sort((a, b) => b.lines.length - a.lines.length || a.name.localeCompare(b.name));
  const n = cards.length;
  const summary = n === 0 ? "Good morning. Nothing new from me today." : `Good morning. ${n} thing${n === 1 ? "" : "s"} for ${list.length} joiner${list.length === 1 ? "" : "s"}, none urgent.`;
  const text = [summary, ...list.map((g) => `${g.name} (${g.lines.length}): ${g.lines.map((l) => l.title).join("; ")}`)].join("\n");
  return { summary, text, groups: list };
}

/**
 * One run: for every recruiter with held cards whose note is due, build the note and mark
 * the cards as delivered in it. Cards whose recruiter has batching off are released now.
 * Cards for joiners without a recruiter aren't batched (nobody to send a note to).
 */
export async function runMorningDigest(db: MarleyDb, orgTimeZone: (orgId: string) => Promise<string>, now = new Date()) {
  const out = { notes: 0, released: 0 };
  if (!featureOn("digest")) return out;
  const held = await db.marleySuggestion.findMany({ where: { status: "open", notifiedAt: null, digestedAt: null }, orderBy: { createdAt: "asc" }, take: 2000 });
  const byRecruiter = new Map<string, typeof held>();
  for (const c of held) {
    const key = `${c.orgId}|${c.recruiterId ?? ""}`;
    byRecruiter.set(key, [...(byRecruiter.get(key) ?? []), c]);
  }
  for (const [key, cards] of byRecruiter) {
    const [orgId, userId] = key.split("|");
    if (!userId) {
      for (const c of cards) await db.marleySuggestion.update({ where: { id: c.id }, data: { notifiedAt: now } });
      continue;
    }
    const prefs = await getPrefs(db, orgId, userId);
    if (!prefs.batch_low_urgency) {
      for (const c of cards) await db.marleySuggestion.update({ where: { id: c.id }, data: { notifiedAt: now } });
      out.released += cards.length;
      continue;
    }
    const tz = prefs.timezone ?? (await orgTimeZone(orgId));
    const { dateKey } = localParts(now, tz);
    const existing = await db.marleyDigest.findFirst({ where: { orgId, userId, localDate: dateKey } });
    if (!isDigestDue(now, tz, prefs.digest_time, Boolean(existing))) continue;
    const r = renderDigest(cards);
    await db.marleyDigest.create({ data: { orgId, userId, localDate: dateKey, summary: r.summary, text: r.text, content: json({ groups: r.groups }), createdAt: now } });
    for (const c of cards) await db.marleySuggestion.update({ where: { id: c.id }, data: { digestedAt: now, notifiedAt: now } });
    console.log(`[marley] morning card for ${userId} (${dateKey}): ${r.summary}`);
    out.notes++;
  }
  return out;
}

/** The note for the recruiter's current local day, if any. */
export async function todaysDigest(db: MarleyDb, orgId: string, userId: string, timeZone: string, now = new Date()) {
  return db.marleyDigest.findFirst({ where: { orgId, userId, localDate: localParts(now, timeZone).dateKey } });
}
