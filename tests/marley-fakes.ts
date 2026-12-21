// In-memory stand-ins for Marley's tests: a tiny Prisma-like store for Marley's own tables
// (flat where-clauses only, as Marley uses them) and fake effects that record what ran.
import type { MarleyDb } from "../src/lib/marley/store";
import type { ExecResult, MarleyEffects, SuggestionRow } from "../src/lib/marley/effects";
import type { CandidateSnapshot } from "../src/lib/marley/facts";

type Row = Record<string, unknown>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !(v instanceof Date) && !Array.isArray(v);
const val = (v: unknown) => (v instanceof Date ? v.getTime() : v);

function matches(row: Row, where: Row = {}): boolean {
  for (const [k, cond] of Object.entries(where)) {
    if (k === "AND") { if (!(cond as Row[]).every((w) => matches(row, w))) return false; continue; }
    if (k === "OR") { if (!(cond as Row[]).some((w) => matches(row, w))) return false; continue; }
    const v = row[k] ?? null;
    if (isObj(cond)) {
      for (const [op, x] of Object.entries(cond)) {
        if (op === "in" && !(x as unknown[]).map(val).includes(val(v))) return false;
        if (op === "not" && (x === null ? v === null : val(v) === val(x))) return false;
        if (op === "gte" && !(v !== null && (val(v) as number) >= (val(x) as number))) return false;
        if (op === "gt" && !(v !== null && (val(v) as number) > (val(x) as number))) return false;
        if (op === "lte" && !(v !== null && (val(v) as number) <= (val(x) as number))) return false;
        if (op === "lt" && !(v !== null && (val(v) as number) < (val(x) as number))) return false;
      }
    } else if (val(v) !== val(cond ?? null)) return false;
  }
  return true;
}

function sortRows(rows: Row[], orderBy?: Row | Row[]) {
  const specs = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).flatMap((o) => Object.entries(o));
  return [...rows].sort((a, b) => {
    for (const [k, dir] of specs) {
      const x = val(a[k]) as number, y = val(b[k]) as number;
      if (x === y) continue;
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      return (x < y ? -1 : 1) * (dir === "desc" ? -1 : 1);
    }
    return 0;
  });
}

const DEFAULTS: Record<string, Row> = {
  marleySuggestion: { status: "open", urgency: "normal", urgencyReason: null, facts: "{}", params: "{}", auto: false, decidedAt: null, decidedBy: null, executedAt: null, result: null, notifiedAt: null, digestedAt: null, recruiterId: null },
  marleyHeldSend: { status: "held", actorName: "", reason: null, releasedAt: null, cancelledAt: null },
  marleyActivity: { userId: "", candidateId: null, detail: "{}", undoKind: null, undoRef: null, undoneAt: null },
  marleyPreference: { userId: "" },
  marleyTrustOffer: { status: "open", streak: 0, decidedAt: null },
  marleyDigest: { content: "{}" },
  marleyAsk: {},
  marleyStandingRequest: { status: "offered", weekday: null, offeredAt: null, decidedAt: null, nextRunAt: null, lastRunAt: null, lastResult: null, cooldownUntil: null },
  marleyAutomationOffer: { status: "offered", evidence: "{}", decidedAt: null, cooldownUntil: null },
};

let seq = 0;

function model(name: string, tables: Record<string, Row[]>) {
  const rows = () => (tables[name] ??= []);
  return {
    async create({ data }: { data: Row }) {
      const row = { id: `${name}_${++seq}`, createdAt: new Date(), updatedAt: new Date(), ...DEFAULTS[name], ...data };
      rows().push(row);
      return { ...row };
    },
    async findFirst({ where, orderBy }: { where?: Row; orderBy?: Row | Row[] } = {}) {
      const r = sortRows(rows().filter((x) => matches(x, where)), orderBy)[0];
      return r ? { ...r } : null;
    },
    async findUnique({ where }: { where: Row }) {
      const r = rows().find((x) => matches(x, where));
      return r ? { ...r } : null;
    },
    async findMany({ where, orderBy, take }: { where?: Row; orderBy?: Row | Row[]; take?: number } = {}) {
      return sortRows(rows().filter((x) => matches(x, where)), orderBy).slice(0, take ?? Infinity).map((r) => ({ ...r }));
    },
    async count({ where }: { where?: Row } = {}) {
      return rows().filter((x) => matches(x, where)).length;
    },
    async update({ where, data }: { where: Row; data: Row }) {
      const r = rows().find((x) => matches(x, where));
      if (!r) throw new Error(`${name}: no row to update`);
      Object.assign(r, data);
      return { ...r };
    },
    async updateMany({ where, data }: { where?: Row; data: Row }) {
      const hit = rows().filter((x) => matches(x, where));
      for (const r of hit) Object.assign(r, data);
      return { count: hit.length };
    },
    async delete({ where }: { where: Row }) {
      const i = rows().findIndex((x) => matches(x, where));
      if (i < 0) throw new Error(`${name}: no row to delete`);
      return rows().splice(i, 1)[0];
    },
  };
}

export function fakeDb() {
  const tables: Record<string, Row[]> = {};
  const db = Object.fromEntries(Object.keys(DEFAULTS).map((n) => [n, model(n, tables)]));
  return { db: db as unknown as MarleyDb, tables };
}

export type FakeEffects = MarleyEffects & { runs: { id: string; kind: string; actor: string }[]; state: { canSend: boolean; quiet: boolean; reason?: string }; delivery: string };

export function fakeEffects(): FakeEffects {
  const e: FakeEffects = {
    runs: [],
    state: { canSend: true, quiet: false },
    delivery: "sent",
    async org() { return { timezone: "UTC", companionName: "Sanya", name: "Acme" }; },
    async sendState() { return e.state; },
    async execute(s: SuggestionRow, actor): Promise<ExecResult> {
      e.runs.push({ id: s.id, kind: s.kind, actor: actor.name });
      if (s.kind === "confirm_arrival") return { ok: true, text: "Ravi is marked joined." };
      return { ok: true, text: "A reminder", sent: { channel: "whatsapp", toMasked: "+91******0000", body: "Hi Ravi, a quick reminder…", messageId: `msg_${e.runs.length}`, delivery: e.delivery } };
    },
  };
  return e;
}

const day = (s: string) => new Date(`${s}T00:00:00Z`);

export function snapshot(over: Partial<CandidateSnapshot> = {}): CandidateSnapshot {
  return {
    id: "cand_ravi", orgId: "org_a", firstName: "Ravi", recruiterId: "user_priya", recruiterName: "Priya",
    status: "pre_joining", joiningDate: day("2026-12-28"), offerAcceptedAt: day("2026-11-20"),
    lastConfirmedAt: day("2026-12-10"), lastInboundAt: day("2026-12-18"), optedOut: false, engagementPaused: false,
    arrivalReportedAt: null, hasContact: true, companionName: "Sanya",
    checklist: [
      { id: "i1", title: "Laptop pickup", status: "pending", required: true, allowUpload: false, category: "other", dueDate: day("2026-12-24") },
      { id: "i2", title: "Bank details", status: "pending", required: true, allowUpload: true, category: "bank", dueDate: day("2026-12-21") },
      { id: "i3", title: "Identity verification", status: "verified", required: true, allowUpload: true, category: "identity", dueDate: null },
    ],
    concerns: [], sentCheckins: [], lastInboundText: null,
    ...over,
  };
}

/** Run `fn` with env flags set, then restore them. */
export async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

export const ALL_ON = { MARLEY_ENABLED: "1", MARLEY_TRUST_DIAL: "1", MARLEY_MORNING_DIGEST: "1", MARLEY_UNDO: "1", MARLEY_RECURRING_ASKS: "1", MARLEY_AUTOMATE_MANUAL: "1" };
