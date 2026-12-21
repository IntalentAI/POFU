import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { featureOn, marleyOn } from "@/lib/marley/config";
import { renderCard } from "@/lib/marley/cards";
import { parseFacts } from "@/lib/marley/facts";
import { getPrefs } from "@/lib/marley/prefs";
import { compareCards } from "@/lib/marley/urgency";
import { todaysDigest, fmtTime, type DigestGroup } from "@/lib/marley/digest";
import { ASK_INTENTS, isAskIntent, parseAnswer, rhythmWords } from "@/lib/marley/asks";
import { parseEvidence } from "@/lib/marley/automate";
import { prismaAnswers } from "@/lib/marley/ports";
import { SUGGESTION_KINDS, TRUST_KINDS } from "@/lib/marley/kinds";
import { parseJson, type MarleyDb } from "@/lib/marley/store";
import { durationWords } from "@/lib/marley/tools";
import { fmtDateTime } from "@/lib/dates";
import { Empty, PageHeader } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import {
  answerAutomation, answerSchedule, answerTrust, askMarley, decideCard, refreshCards, savePreference,
  stopAutomationAction, stopSchedule, undoEntry, undoLatestAction,
} from "./actions";

const mdb = db as unknown as MarleyDb;
const DAY = 86_400_000;

type SP = { who?: string; joiner?: string; said?: string; answer?: string };

export default async function MarleyFeed({ searchParams }: { searchParams: Promise<SP> }) {
  if (!marleyOn()) notFound();
  const user = await requireUser();
  const sp = await searchParams;
  const now = new Date();
  const prefs = await getPrefs(mdb, user.orgId, user.id);
  const tz = prefs.timezone ?? user.org.timezone;
  const who = sp.who === "all" ? "all" : "mine";
  const on = { trust: featureOn("trust"), digest: featureOn("digest"), undo: featureOn("undo"), asks: featureOn("asks"), automate: featureOn("automate") };

  const scope = { orgId: user.orgId, ...(who === "mine" ? { recruiterId: user.id } : {}) };
  const [open, recent, activity, digest, trustOffers, schedules, automations] = await Promise.all([
    db.marleySuggestion.findMany({ where: { ...scope, status: "open" }, take: 300 }),
    db.marleySuggestion.findMany({ where: { ...scope, status: { in: ["held", "done", "auto_done", "failed", "blocked", "undone"] }, updatedAt: { gte: new Date(now.getTime() - 3 * DAY) } }, orderBy: { updatedAt: "desc" }, take: 30 }),
    db.marleyActivity.findMany({ where: { orgId: user.orgId, userId: user.id }, orderBy: { createdAt: "desc" }, take: 15 }),
    on.digest ? todaysDigest(mdb, user.orgId, user.id, tz, now) : Promise.resolve(null),
    on.trust ? db.marleyTrustOffer.findMany({ where: { orgId: user.orgId, userId: user.id, status: "open" } }) : Promise.resolve([]),
    on.asks ? db.marleyStandingRequest.findMany({ where: { orgId: user.orgId, userId: user.id, status: { in: ["offered", "active"] } }, orderBy: { createdAt: "desc" } }) : Promise.resolve([]),
    on.automate ? db.marleyAutomationOffer.findMany({ where: { orgId: user.orgId, userId: user.id, status: { in: ["offered", "accepted"] } }, orderBy: { createdAt: "desc" } }) : Promise.resolve([]),
  ]);

  const joinerIds = [...new Set(open.map((c) => c.candidateId))];
  const joiners = joinerIds.length ? await db.candidate.findMany({ where: { id: { in: joinerIds }, orgId: user.orgId }, select: { id: true, firstName: true, lastName: true } }) : [];
  const filter = (c: { candidateId: string }) => !sp.joiner || c.candidateId === sp.joiner;
  const daysToJoin = (c: { facts: string }) => parseFacts(c.facts)?.daysToJoin ?? 999;
  const cards = open.filter(filter).sort((a, b) => compareCards({ ...a, daysToJoin: daysToJoin(a) }, { ...b, daysToJoin: daysToJoin(b) }));
  const urgent = cards.filter((c) => c.urgency === "urgent");
  const answer = sp.answer && isAskIntent(sp.answer) ? await prismaAnswers({ orgId: user.orgId, userId: user.id, intent: sp.answer, now }) : null;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Marley"
        subtitle={`${cards.length} waiting${urgent.length ? ` · ${urgent.length} urgent` : ""}`}
        actions={<form action={refreshCards}><SubmitButton className="btn-secondary" pendingText="Looking…">Look again</SubmitButton></form>}
      />

      {sp.said && <div className="card mb-4 border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-900">{sp.said}</div>}

      {on.digest && digest && <MorningCard summary={digest.summary} groups={parseJson<{ groups: DigestGroup[] }>(digest.content, { groups: [] }).groups} />}

      {trustOffers.map((o) => (
        <Offer key={o.id} text={o.message}>
          <form action={answerTrust.bind(null, o.id, true)}><SubmitButton className="btn-primary">Yes, do it on your own</SubmitButton></form>
          <form action={answerTrust.bind(null, o.id, false)}><SubmitButton className="btn-secondary">No, keep asking me</SubmitButton></form>
        </Offer>
      ))}
      {schedules.filter((r) => r.status === "offered").map((r) => (
        <Offer key={r.id} text={r.message}>
          <form action={answerSchedule.bind(null, r.id, true)}><SubmitButton className="btn-primary">Yes</SubmitButton></form>
          <form action={answerSchedule.bind(null, r.id, false)}><SubmitButton className="btn-secondary">No</SubmitButton></form>
        </Offer>
      ))}
      {automations.filter((a) => a.status === "offered").map((a) => (
        <Offer key={a.id} text={a.message}>
          <form action={answerAutomation.bind(null, a.id, true)} className="w-full space-y-2">
            <label className="label" htmlFor={`t-${a.id}`}>What {user.org.companionName} would send (edit before saying yes)</label>
            <textarea id={`t-${a.id}`} name="text" defaultValue={a.template} rows={3} className="input" />
            <div className="flex flex-wrap gap-2">
              <SubmitButton className="btn-primary">Yes, add it to their journey</SubmitButton>
              <button formAction={answerAutomation.bind(null, a.id, false)} className="btn-secondary">No</button>
            </div>
            {(() => { const e = parseEvidence(a.evidence); return e ? <p className="text-xs text-zinc-500">{e.occurrences} joiners by hand; would have gone to {e.eligible} in the last {e.windowDays} days.</p> : null; })()}
          </form>
        </Offer>
      ))}

      <form className="mb-3 flex flex-wrap items-center gap-2" method="get">
        <div className="flex rounded-lg border border-zinc-300 bg-white p-0.5 text-sm">
          {(["mine", "all"] as const).map((w) => (
            <Link key={w} href={`/marley?who=${w}`} className={`rounded-md px-3 py-1 ${who === w ? "bg-brand-50 font-medium text-brand-700" : "text-zinc-600"}`}>{w === "mine" ? "My joiners" : "Everyone"}</Link>
          ))}
        </div>
        <input type="hidden" name="who" value={who} />
        <div className="relative">
          <select name="joiner" defaultValue={sp.joiner ?? ""} className="input appearance-none pr-9" aria-label="Filter by joiner">
            <option value="">All joiners</option>
            {joiners.map((j) => <option key={j.id} value={j.id}>{j.firstName} {j.lastName}</option>)}
          </select>
          <span aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-zinc-500">▾</span>
        </div>
        <button className="btn-secondary">Show</button>
      </form>

      <section className="space-y-3">
        {cards.length === 0 ? <div className="card"><Empty>Nothing waiting for you.</Empty></div> : cards.map((c) => <CardView key={c.id} row={c} />)}
      </section>

      {recent.filter(filter).length > 0 && (
        <section className="mt-8">
          <h2 className="h2 mb-2">Recently</h2>
          <div className="space-y-2">{recent.filter(filter).map((c) => <CardView key={c.id} row={c} compact />)}</div>
        </section>
      )}

      {on.asks && (
        <section className="mt-8">
          <h2 className="h2 mb-2">Ask Marley</h2>
          <div className="flex flex-wrap gap-2">
            {Object.entries(ASK_INTENTS).map(([k, v]) => (
              <form key={k} action={askMarley.bind(null, k)}><SubmitButton className={`btn-secondary ${sp.answer === k ? "border-brand-500" : ""}`}>{v.question}</SubmitButton></form>
            ))}
          </div>
          {answer && <AnswerList title={answer.title} items={answer.items} />}
          {schedules.filter((r) => r.status === "active").map((r) => {
            const last = parseAnswer(r.lastResult);
            return (
              <div key={r.id} className="card mt-3 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="text-sm"><span className="font-medium">{ASK_INTENTS[r.intentKey as keyof typeof ASK_INTENTS]?.question}</span> <span className="text-zinc-500">· {rhythmWords(r)}</span></div>
                  <form action={stopSchedule.bind(null, r.id)}><SubmitButton className="btn-ghost py-1 text-xs">Stop</SubmitButton></form>
                </div>
                {last ? <AnswerList title={`Ready ${fmtDateTime(r.lastRunAt, tz)}`} items={last.items} /> : <p className="mt-1 text-xs text-zinc-500">First one {fmtDateTime(r.nextRunAt, tz)}.</p>}
              </div>
            );
          })}
        </section>
      )}

      {automations.filter((a) => a.status === "accepted").length > 0 && (
        <section className="mt-8">
          <h2 className="h2 mb-2">Messages Marley added to your joiners&apos; journeys</h2>
          {automations.filter((a) => a.status === "accepted").map((a) => (
            <div key={a.id} className="card mb-2 flex items-start justify-between gap-3 p-4">
              <p className="whitespace-pre-line text-sm text-zinc-700">{a.template}</p>
              <form action={stopAutomationAction.bind(null, a.id)}><SubmitButton className="btn-ghost py-1 text-xs">Stop</SubmitButton></form>
            </div>
          ))}
        </section>
      )}

      <section className="mt-8">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="h2">What Marley and {user.org.companionName} did</h2>
          {on.undo && <form action={undoLatestAction}><SubmitButton className="btn-secondary py-1 text-xs">Undo that</SubmitButton></form>}
        </div>
        <div className="card divide-y divide-zinc-100">
          {activity.length === 0 ? <Empty>Nothing yet.</Empty> : activity.map((a) => (
            <div key={a.id} className="flex items-start gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className={`text-sm ${a.undoneAt ? "text-zinc-400 line-through" : "text-zinc-800"}`}>{a.text}</p>
                <p className="text-xs text-zinc-500">{fmtDateTime(a.createdAt, tz)}</p>
              </div>
              {on.undo && a.undoKind && !a.undoneAt && (
                <form action={undoEntry.bind(null, a.id)}><SubmitButton className="btn-ghost py-1 text-xs">Undo</SubmitButton></form>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="mt-8 mb-10">
        <h2 className="h2 mb-2">How Marley works for you</h2>
        <div className="card divide-y divide-zinc-100">
          {on.digest && (
            <>
              <PrefRow label={`Morning card at ${fmtTime(prefs.digest_time)}, working days`} action={savePreference.bind(null, "set_morning_card_time")}>
                <input name="time" type="time" step={900} defaultValue={prefs.digest_time} className="input w-32" aria-label="Morning card time" />
              </PrefRow>
              <PrefRow label={prefs.batch_low_urgency ? "Only urgent things interrupt you" : "Everything comes as it happens"} action={savePreference.bind(null, "set_morning_card")}>
                <input type="hidden" name="on" value={prefs.batch_low_urgency ? "off" : "on"} />
                <span className="text-xs text-zinc-500">{prefs.batch_low_urgency ? "Switch to everything at once" : "Switch to the morning card"}</span>
              </PrefRow>
            </>
          )}
          <PrefRow label={`Time zone: ${tz}`} action={savePreference.bind(null, "set_time_zone")}>
            <input name="timeZone" defaultValue={prefs.timezone ?? ""} placeholder={user.org.timezone} className="input w-44" aria-label="Time zone" />
          </PrefRow>
          {on.undo && (
            <PrefRow label={`Hold messages before sending: ${durationWords(prefs.hold_seconds)}`} action={savePreference.bind(null, "set_hold_window")}>
              <input name="seconds" type="number" min={0} max={900} step={15} defaultValue={prefs.hold_seconds} className="input w-24" aria-label="Hold seconds" />
            </PrefRow>
          )}
          {on.trust && TRUST_KINDS.map((k) => {
            const auto = prefs.auto_kinds.includes(k);
            return (
              <PrefRow key={k} label={`${SUGGESTION_KINDS[k].label.replace(/^./, (x) => x.toUpperCase())}: ${auto ? "Marley does these on its own" : "Marley asks you first"}`} action={savePreference.bind(null, "set_automatic")}>
                <input type="hidden" name="kind" value={k} />
                <input type="hidden" name="on" value={auto ? "off" : "on"} />
                <span className="text-xs text-zinc-500">{auto ? "Ask me first" : "Do these on your own"}</span>
              </PrefRow>
            );
          })}
          {on.asks && (
            <PrefRow label={prefs.ask_suggestions ? "Marley notices questions you ask regularly" : "Marley doesn't track your questions"} action={savePreference.bind(null, "set_question_suggestions")}>
              <input type="hidden" name="on" value={prefs.ask_suggestions ? "off" : "on"} />
              <span className="text-xs text-zinc-500">{prefs.ask_suggestions ? "Stop" : "Start"}</span>
            </PrefRow>
          )}
          {on.automate && (
            <PrefRow label={prefs.automation_offers ? "Marley offers to automate messages you keep sending by hand" : "Marley doesn't offer to automate your messages"} action={savePreference.bind(null, "set_automation_offers")}>
              <input type="hidden" name="on" value={prefs.automation_offers ? "off" : "on"} />
              <span className="text-xs text-zinc-500">{prefs.automation_offers ? "Stop" : "Start"}</span>
            </PrefRow>
          )}
        </div>
      </section>
    </div>
  );
}

type Row = { id: string; candidateId: string; kind: string; status: string; urgency: string; facts: string; params: string; updatedAt: Date };

function CardView({ row, compact }: { row: Row; compact?: boolean }) {
  const card = renderCard(row);
  const urgent = card.urgency === "urgent" && row.status === "open";
  return (
    <article className={`card p-4 ${urgent ? "border-red-200" : ""}`}>
      <div className="flex flex-wrap items-center gap-2">
        {urgent && <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 ring-1 ring-inset ring-red-200">Urgent</span>}
        <Link href={`/candidates/${row.candidateId}`} className="font-medium hover:underline">{card.title}</Link>
        {compact && <span className="text-xs text-zinc-500">· {card.statusLine}</span>}
      </div>
      <p className="mt-1 text-sm text-zinc-700">{card.why}</p>
      {!compact && card.candidateQuote && <blockquote className="mt-2 border-l-2 border-zinc-200 pl-3 text-sm italic text-zinc-600">{card.candidateQuote.by}: &ldquo;{card.candidateQuote.text}&rdquo;</blockquote>}
      {!compact && card.question && (
        <div className="mt-3 rounded-lg bg-zinc-50 p-3">
          <p className="text-sm font-medium text-zinc-900">{card.question}</p>
          {card.whatHappensOnYes && <p className="mt-0.5 text-xs text-zinc-600">{card.whatHappensOnYes}</p>}
          {row.kind === "correction" ? (
            <form action={decideCard.bind(null, row.id, true)} className="mt-2 space-y-2">
              <textarea name="correction" rows={3} className="input" placeholder="Write the correction" aria-label="Correction" />
              <div className="flex gap-2">
                <SubmitButton className="btn-primary">Send</SubmitButton>
                <button formAction={decideCard.bind(null, row.id, false)} className="btn-secondary">No</button>
              </div>
            </form>
          ) : (
            <div className="mt-2 flex gap-2">
              <form action={decideCard.bind(null, row.id, true)}><SubmitButton className="btn-primary">Yes</SubmitButton></form>
              <form action={decideCard.bind(null, row.id, false)}><SubmitButton className="btn-secondary">No</SubmitButton></form>
            </div>
          )}
        </div>
      )}
      {!compact && !card.question && row.status === "open" && <p className="mt-2 text-xs text-zinc-500">Open the joiner&apos;s page to handle this.</p>}
    </article>
  );
}

function MorningCard({ summary, groups }: { summary: string; groups: DigestGroup[] }) {
  return (
    <section className="card mb-4 p-4">
      <p className="text-sm font-medium">{summary}</p>
      <ul className="mt-2 space-y-1">
        {groups.map((g) => (
          <li key={g.candidateId} className="text-sm text-zinc-700">
            <Link href={`/candidates/${g.candidateId}`} className="font-medium hover:underline">{g.name}</Link> ({g.lines.length}): {g.lines.map((l) => l.title).join("; ")}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Offer({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <section className="card mb-4 border-brand-200 p-4">
      <p className="text-sm text-zinc-800">{text}</p>
      <div className="mt-3 flex flex-wrap gap-2">{children}</div>
    </section>
  );
}

function AnswerList({ title, items }: { title: string; items: { candidateId: string; name: string; detail: string }[] }) {
  return (
    <div className="mt-3">
      <p className="text-xs font-medium text-zinc-500">{title}</p>
      {items.length === 0 ? <p className="text-sm text-zinc-600">Nobody right now.</p> : (
        <ul className="mt-1 space-y-1">
          {items.map((i) => (
            <li key={i.candidateId} className="text-sm"><Link href={`/candidates/${i.candidateId}`} className="font-medium hover:underline">{i.name}</Link> <span className="text-zinc-500">· {i.detail}</span></li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PrefRow({ label, action, children }: { label: string; action: (f: FormData) => Promise<void>; children: React.ReactNode }) {
  return (
    <form action={action} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <span className="text-sm text-zinc-800">{label}</span>
      <span className="flex items-center gap-2">{children}<SubmitButton className="btn-secondary py-1 text-xs">Change</SubmitButton></span>
    </form>
  );
}
