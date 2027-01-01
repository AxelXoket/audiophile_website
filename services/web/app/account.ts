import type { components, paths } from "./accounts.generated";

type Schema = components["schemas"];
type Account = Schema["Membership"];
type Period = Schema["SubscriptionStatus"];
type Item = Schema["Items"][number];
export type Section = Schema["AccountExport"]["section"];
type ReadPath = Extract<keyof paths, "/api/v1/collection" |
  "/api/v1/membership" | "/api/v1/membership/sales" | "/api/v1/preferences/chat-history">;

export type Panel =
  | { kind: "loading" | "unavailable" }
  // `ended` marks a member whose session the server closed. A guest and a reader who signed out carry no mark.
  | { kind: "signed-out"; ended?: true }
  | {
      kind: "member";
      period: Period | null;
      collection: Item[] | null;
      sales: "closed" | "unavailable";
      save: boolean | null;
    };
type Member = Extract<Panel, { kind: "member" }>;

export class AccountError extends Error {
  readonly status: number;
  readonly retryAfter?: number;
  constructor(status: number, retryAfter?: string | null) {
    super("Account request did not complete");
    this.status = status;
    if (status === 429 && retryAfter && /^[1-9]\d{0,8}$/.test(retryAfter)) this.retryAfter = Number(retryAfter);
  }
}

export class ReservationDeclined extends AccountError {
  constructor() { super(503); }
}

export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function check(ok: unknown, status = 502): asserts ok {
  if (!ok) throw new AccountError(status);
}

export const integer = (x: unknown, min = 0) => typeof x === "number" && Number.isSafeInteger(x) && x >= min;
export const unique = (values: unknown[]) => new Set(values).size === values.length;

/** Ends with the first of its signals, for the reason of that one. Safari has AbortSignal.any since 17.4 and an older iPhone stays on 16. */
export function either(...signals: AbortSignal[]) {
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
  const first = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) first.abort(signal.reason);
    signal.addEventListener("abort", () => first.abort(signal.reason), { signal: first.signal });
  }
  return first.signal;
}

/** The address in a text, or null when the text is none. URL.canParse and URL.parse are newer than an older iPhone. */
export function address(text: unknown) {
  try { return typeof text === "string" ? new URL(text) : null; }
  catch { return null; }
}

function account(value: unknown): Account | null {
  if (!object(value) || (value.plan !== "free" && value.plan !== "premium")
      || typeof value.csrfToken !== "string" || !value.csrfToken.trim()) return null;
  return { plan: value.plan, csrfToken: value.csrfToken };
}

function collection(value: unknown): Item[] | null {
  if (!Array.isArray(value)) return null;
  const ids = new Set<string>();
  const items: Item[] = [];
  for (const row of value) {
    if (!object(row) || typeof row.variantId !== "string" || !row.variantId ||
        ids.has(row.variantId) || typeof row.available !== "boolean") return null;
    ids.add(row.variantId);
    items.push({ variantId: row.variantId, available: row.available });
  }
  return items;
}

export function validDate(text: string): boolean {
  if (!/^(?!0000)\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(text)) return false;
  // Date.parse can roll an invalid day into the following month.
  const clock = Date.parse(text);
  if (!Number.isFinite(clock)) return false;
  const day = text.slice(0, 10);
  return new Date(day).toISOString().slice(0, 10) === day &&
    clock >= Date.parse("0001-01-01T00:00:00Z") && clock < Date.parse("+010000-01-01T00:00:00Z");
}

function period(value: unknown, plan: Account["plan"]): Period | null {
  if (!object(value) || value.plan !== plan) return null;
  const { state, cadence, paidUntil } = value;
  if (cadence !== "monthly" && cadence !== "yearly" && cadence !== null) return null;
  if (paidUntil !== null && (typeof paidUntil !== "string" || !validDate(paidUntil))) return null;
  if (state !== "none" && state !== "pending" && state !== "active" && state !== "paid" &&
      state !== "ending" && state !== "past_due" && state !== "expired" && state !== "revoked") return null;
  return { plan, state, cadence, paidUntil };
}

export function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function member(value: unknown, allowed: readonly string[]): value is string {
  return typeof value === "string" && allowed.includes(value);
}

export function identifier(value: unknown) {
  return typeof value === "string" && value.length > 0 && [...value].length <= 128;
}

export function uuid(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

export function destination(value: unknown) {
  return exact(value, ["market", "shipTo", "currency"]) &&
    typeof value.market === "string" && /^[A-Z]{2}$/.test(value.market) &&
    typeof value.shipTo === "string" && /^[A-Z]{2}$/.test(value.shipTo) &&
    typeof value.currency === "string" && /^[A-Z]{3}$/.test(value.currency);
}

export const watchTopics = ["price", "restock", "alternative", "launch", "update", "issue", "firmware", "promotion-start", "promotion-end"] as const;

export function watch(value: unknown): boolean {
  if (!exact(value, ["id", "topic", "variantId", "seller", "alternative", "maximum", "destination"]) ||
      !uuid(value.id) || !identifier(value.variantId) || !destination(value.destination) ||
      !member(value.topic, watchTopics)) return false;
  const { seller, alternative, maximum, topic } = value;
  if (seller !== null && (typeof seller !== "string" || !/^[a-zA-Z0-9_.-]{1,128}$/.test(seller))) return false;
  if (topic === "alternative" ? !identifier(alternative) : alternative !== null) return false;
  // Multiplying a valid decimal such as 0.0003 by 10000 can round below an integer.
  return topic === "price" ? typeof maximum === "number" && maximum > 0 && maximum <= 1e9 &&
    maximum === Number(maximum.toFixed(4)) : maximum === null;
}

const listeningContexts = ["unspecified", "commute", "studio", "office", "home", "exercise", "glasses",
  "foam-tips", "silicone-tips", "stock-pads", "replacement-pads", "long-term"];
export const preferenceOptions = {
  form: ["in-ear", "over-ear", "on-ear", "wireless-in-ear"],
  driver: ["planar", "dynamic", "armature", "electrostatic", "hybrid"],
  enclosure: ["open", "closed", "semi-open"],
  bass: listeningContexts, vocals: listeningContexts, treble: listeningContexts, soundstage: listeningContexts,
  comfort: listeningContexts, isolation: listeningContexts, leakage: listeningContexts, fit: listeningContexts,
  weight: []
} satisfies Record<Schema["ListeningPreference"]["field"], string[]>;

export function preference(row: unknown): boolean {
  if (!object(row) || !Object.keys(row).every(key => ["field", "importance", "value", "maximumGrams"].includes(key))) {
    return false;
  }
  const { field, importance, value, maximumGrams } = row;
  if (!member(importance, ["must", "prefer", "ignore"])) return false;
  const ignore = importance === "ignore";
  if (field === "weight") {
    return value == null && (ignore ? maximumGrams == null :
      typeof maximumGrams === "number" && maximumGrams > 0 && maximumGrams <= 5000);
  }
  if (maximumGrams != null) return false;
  if (typeof field !== "string" || !Object.hasOwn(preferenceOptions, field)) return false;
  return ignore ? value == null : member(value, preferenceOptions[field as keyof typeof preferenceOptions]);
}

function distinct(values: unknown, valid: (value: unknown) => boolean): boolean {
  if (!Array.isArray(values) || !values.every(valid)) return false;
  // Preference objects compare by value even if the wire order of their keys differs.
  return new Set(values.map(value => object(value) ? JSON.stringify(value, Object.keys(value).sort()) : value)).size === values.length;
}

export function researchId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(id);
}

function requestRecord(row: unknown): boolean {
  if (!exact(row, ["id", "createdAt", "operation", "variantIds", "lang", "topics", "maximum",
      "destination", "preferences"]) || !uuid(row.id) || typeof row.createdAt !== "string" ||
      !validDate(row.createdAt) || !member(row.operation, ["assistant", "research"]) ||
      !member(row.lang, ["en", "tr"])) return false;
  const { maximum, variantIds, topics, preferences } = row;
  if (maximum !== null && !(typeof maximum === "number" && maximum > 0 && maximum <= 1e8)) return false;
  if ((maximum !== null || row.destination !== null) && !destination(row.destination)) return false;
  return Array.isArray(variantIds) && variantIds.length <= 5 &&
    distinct(variantIds, researchId) &&
    distinct(topics, topic => member(topic, ["bass", "vocals", "treble", "comfort", "isolation",
      "wireless", "weight", "driver", "enclosure", "impedance", "sensitivity", "price", "measurement", "compare"])) &&
    Array.isArray(preferences) && preferences.length <= 12 && distinct(preferences, preference);
}

function validItems(section: Section, items: unknown[]): boolean {
  switch (section) {
    case "profile": {
      const [row] = items;
      if (items.length !== 1 || !exact(row, ["signIn", "authenticator", "membership"]) ||
          !member(row.signIn, ["google", "password"]) || typeof row.authenticator !== "boolean") return false;
      const status = row.membership;
      return exact(status, ["plan", "state", "cadence", "paidUntil"]) &&
        (status.plan === "free" || status.plan === "premium") && period(status, status.plan) !== null;
    }
    case "collection": return items.every(row => exact(row, ["id"]) && identifier(row.id));
    case "comments": return items.every(row => exact(row, ["id", "parent", "variantId", "name", "createdAt", "text"]) &&
      uuid(row.id) && (row.parent === null || uuid(row.parent)) && identifier(row.variantId) &&
      typeof row.name === "string" && [...row.name].length >= 2 && [...row.name].length <= 32 &&
      typeof row.createdAt === "string" && validDate(row.createdAt) &&
      typeof row.text === "string" && row.text.trim() && [...row.text].length <= 2000);
    case "likes": return items.every(row => exact(row, ["id", "commentId"]) && uuid(row.id) && uuid(row.commentId));
    case "watches": return items.every(watch);
    case "requests": return items.every(requestRecord);
    default: return false;
  }
}

// A duplicate key could hide another value in a download or a reservation refusal.
async function readPrivateJson(file: Blob | Response): Promise<unknown> {
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  let properties = 0;
  const value: unknown = JSON.parse(raw, (_, item) => {
    if (object(item)) properties += Object.keys(item).length;
    return item;
  });
  for (const [part] of raw.matchAll(/"(?:[^"\\]|\\.)*"|:/g)) {
    if (part === ":") properties--;
  }
  if (properties !== 0) throw new AccountError(503);
  return value;
}

export type Login = { csrf: string; tag: string };

// This controls presentation. The server authorizes every private operation.
export function premiumVisible(panel: Panel, now: number): boolean {
  const period = panel.kind === "member" ? panel.period : null;
  if (!period || period.plan !== "premium") return false;
  if (period.state === "active" && period.paidUntil === null) return true;
  return period.paidUntil !== null && Date.parse(period.paidUntil) > now &&
    ["active", "paid", "ending", "past_due"].includes(period.state);
}

function privateResponse(response: Response) {
  const cache = response.headers.get("cache-control") ?? "";
  if (!/(?:^|,)\s*no-store\s*(?:,|$)/i.test(cache) || response.redirected) throw new AccountError(503);
}

function requireJson(response: Response) {
  if (response.status !== 200 ||
      response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new AccountError(503);
  }
}

async function json(response: Response): Promise<unknown> {
  requireJson(response);
  return response.json();
}

/**
 * What a page remembers about its reader between panels. A return to the tab builds a new panel,
 * and the reason for a refusal must outlive the old one. An exit or a sign-in in another tab is no news here.
 */
export function accountMemory(changes?: BroadcastChannel) {
  const memory = { seen: false, parting: false };
  changes?.addEventListener("message", () => { memory.seen = false; });
  return memory;
}
const page = accountMemory(typeof window !== "undefined" && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("account-change") : undefined);

/** `parts` counts what is read beside the session: nothing, the collection alone, or everything. */
export function createAccount(send: typeof fetch, show: (view: Panel) => void, parts: 0 | 1 | 4 = 4, memory = page) {
  let shown: Panel = { kind: "loading" };
  // A member on the screen is what a later refusal can end.
  const render = (view: Panel) => { shown = view; if (view.kind === "member") memory.seen = true; show(view); };
  let scope = new AbortController();
  let token = "";
  let binding = "";
  // Each part of a download has a lock of its own.
  const exporting = new Set<string>();
  let reserved = false;
  // Only the last read may answer. A change that was saved while it ran is newer than what it brings.
  let reads = 0, newest: Promise<boolean> = Promise.resolve(false);
  let changes: ((view: Member) => Member)[] = [];
  const saving = new Map<string, { value: boolean; sent: boolean; ask: (value: boolean) => Promise<void>; done: Promise<boolean> }>();
  const cursors = new Map<Section, { after: string; seen: Set<string> }>();

  function clear(kind: "loading" | "signed-out" | "unavailable" = "loading") {
    scope.abort();
    scope = new AbortController();
    cursors.clear();
    historyPages.clear();
    saving.clear();
    changes = [];
    token = "";
    binding = "";
    exporting.clear();
    reserved = false;
    // The reason stays with a guest who is asked about once more.
    const ended = kind === "signed-out" && (memory.seen && !memory.parting || shown.kind === "signed-out" && !!shown.ended);
    if (kind === "signed-out") memory.seen = false;
    render(ended ? { kind: "signed-out", ended } : { kind });
  }

  /** A request that `stays` reaches the server even when the page leaves meanwhile. Its answer still ends with the login. */
  async function request(signal: AbortSignal, path: string, method = "GET", body?: object, key?: string, stays = false) {
    signal.throwIfAborted();
    const headers = new Headers({ Accept: "application/json" });
    if (key) headers.set("Idempotency-Key", key);
    if (body) headers.set("Content-Type", "application/json");
    if (method !== "GET") headers.set("X-CSRF-Token", token);
    // This one read asks who is here now, so it names no login.
    if (binding && !(method === "GET" && path === "/api/v1/me")) headers.set("X-Session-Scope", binding);
    const limit = AbortSignal.timeout(12000);
    const response = await send(path, { method, signal: stays ? limit : either(signal, limit), keepalive: stays, headers, credentials: "same-origin",
      mode: "same-origin", redirect: "error", cache: "no-store", body: body && JSON.stringify(body) });
    signal.throwIfAborted();
    if (response.status === 401) {
      clear("signed-out");
      throw new AccountError(401);
    }
    if (key && response.status === 503 &&
        response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/problem+json") {
      privateResponse(response);
      const cache = response.headers.get("cache-control")!.toLowerCase().split(",").map(value => value.trim());
      check(cache.includes("private") && !cache.includes("public"));
      const problem = await readPrivateJson(response).catch(() => undefined);
      signal.throwIfAborted();
      if (object(problem) && problem.status === 503 && problem.type === "/problems/reservation-declined")
        throw new ReservationDeclined();
    }
    if (!response.ok) throw new AccountError(response.status, response.headers.get("retry-after"));
    privateResponse(response);
    return response;
  }

  async function read(signal: AbortSignal, path: ReadPath) {
    try {
      return await json(await request(signal, path));
    } catch {
      return null;
    }
  }

  /** The login that the server answers now, with the tag that names it. */
  async function enter(signal: AbortSignal) {
    try {
      const response = await request(signal, "/api/v1/me");
      const tag = response.headers.get("X-Session-Scope");
      const session = tag && /^[A-F0-9]{64}$/.test(tag) && account(await json(response));
      return session ? { ...session, tag } : null;
    } catch {
      return null;
    }
  }

  /**
   * Reads the account again. The shown view leaves first. Read `quietly`, it stays until the answer, and longer when none comes.
   * The end of the session or another login still takes it away at once.
   */
  function refresh(force = false, quietly = false) {
    if (reserved && !force) return Promise.resolve(false);
    return newest = reread(quietly);
  }

  async function reread(quietly: boolean): Promise<boolean> {
    if (!quietly) clear();
    const turn = ++reads, settled = shown.kind !== "loading";
    let { signal } = scope;
    const late = () => signal.aborted || turn !== reads;
    // A read that another one has overtaken ends as that one does.
    const overtaken = () => turn !== reads && newest;
    changes = [];
    const session = await enter(signal);
    if (late()) return overtaken();
    if (!session) {
      if (!settled) clear("unavailable");
      return false;
    }
    // Another login, also after a guest. What the last one had goes before the list of this one is here.
    if (binding !== session.tag && (binding || settled)) {
      clear();
      ({ signal } = scope);
    }
    binding = session.tag;
    token = session.csrfToken;
    const [items, status, sales, preference] = await Promise.all(([
      "/api/v1/collection", "/api/v1/membership", "/api/v1/membership/sales", "/api/v1/preferences/chat-history"
    ] as const).slice(0, parts).map(path => read(signal, path)));
    if (late()) return overtaken();
    const list = collection(items);
    // A failed read is no news about what is on the screen. A membership also has to be of the plan that the server names now.
    const last = shown.kind === "member" ? shown : null, paid = last?.period?.plan === session.plan ? last.period : null;
    render(changes.reduce<Member>((view, change) => change(view), {
      kind: "member", period: period(status, session.plan) ?? paid, collection: list ?? last?.collection ?? null,
      sales: object(sales) ? sales.available === false && Array.isArray(sales.prices) && sales.prices.length === 0 ?
        "closed" : "unavailable" : last?.sales ?? "unavailable",
      save: object(preference) && typeof preference.save === "boolean" ? preference.save : last?.save ?? null
    }));
    return (list !== null || parts !== 1) && !signal.aborted;
  }

  /**
   * Saves one thing and shows it in its place. Nothing else is read again. Two things are saved side by side. The presses on one thing
   * follow each other: what comes while its request runs waits for the answer, and only the last of them is sent.
   */
  async function write(path: string, value: boolean, ask: (value: boolean) => Promise<void>, put: (view: Member, value: boolean) => Member) {
    if (!token || reserved) return false;
    const before = saving.get(path);
    if (before) {
      before.value = value;
      return before.done;
    }
    const { signal } = scope, job = { value, sent: value, ask, done: Promise.resolve(false) };
    const run = async () => {
      for (;;) {
        const sent = job.sent = job.value;
        try {
          await ask(sent);
          signal.throwIfAborted();
          const change = (view: Member) => put(view, sent);
          changes.push(change);
          if (shown.kind === "member") render(change(shown));
          if (job.value === sent) return true;
        } catch (error) {
          if (signal.aborted) return false;
          if (error instanceof AccountError && error.status === 403 && !await refresh(false, true)) return false;
          if (job.value === sent) throw error;
        }
      }
    };
    saving.set(path, job);
    return job.done = run().finally(() => { if (saving.get(path) === job) saving.delete(path); });
  }

  function setCollected(id: string, saved: boolean) {
    if (!id || id === "." || id === ".." || /[\\/\0]/.test(id)) throw new AccountError(422);
    const path = "/api/v1/collection/" + encodeURIComponent(id), { signal } = scope;
    return write(path, saved, async saved => {
      const response = await request(signal, path, saved ? "PUT" : "DELETE", undefined, undefined, true);
      check(response.status === 204, 503);
    }, (view, saved) => ({ ...view, collection: view.collection &&
      [...view.collection.filter(item => item.variantId !== id), ...saved ? [{ variantId: id, available: true }] : []] }));
  }

  function setHistory(save: boolean) {
    const path = "/api/v1/preferences/chat-history", { signal } = scope;
    return write(path, save, async save => {
      const result = await json(await request(signal, path, "PUT", { save }, undefined, true));
      check(object(result) && result.save === save, 503);
    }, (view, save) => ({ ...view, save }));
  }

  const historyPages = new Map<Section, { after: string; seen: Set<string> }>();
  async function exportPage(section: Section, listing = false) {
    if (!token) throw new AccountError(401);
    const own = section + listing;
    if (exporting.has(own)) throw new AccountError(429);
    const { signal } = scope;
    const pages = listing ? historyPages : cursors;
    const cursor = pages.get(section);
    const seen = cursor?.seen ?? new Set<string>();
    exporting.add(own);
    try {
      const response = await request(signal, "/api/v1/export", "POST", { section, after: cursor?.after });
      if (response.headers.get("content-disposition") !== "attachment; filename=account.json") {
        throw new AccountError(503);
      }
      requireJson(response);
      const file = await response.blob();
      const page = await readPrivateJson(file);
      signal.throwIfAborted();
      if (!exact(page, ["version", "section", "items", "next"]) || page.version !== 1 || page.section !== section ||
          !Array.isArray(page.items) || page.items.length > 25 || !validItems(section, page.items)) {
        throw new AccountError(503);
      }
      const next = page.next;
      if (next !== null && (section === "profile" || typeof next !== "string" ||
          seen.has(next) || !next || next.includes("\0") || [...next].length > 128 ||
          (section !== "collection" && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(next)))) {
        throw new AccountError(503);
      }
      if (next === null) pages.delete(section);
      else pages.set(section, { after: next, seen: seen.add(next) });
      return { file, more: next !== null };
    } catch (error) {
      if (signal.aborted && !(error instanceof AccountError && error.status === 401)) signal.throwIfAborted();
      if (error instanceof AccountError) {
        if (error.status === 409) pages.delete(section);
        // A refused export leaves the session open. Only a session the server closed signs the page out.
        if (error.status === 403) await refresh(true, true);
        throw error;
      }
      throw new AccountError(503);
    } finally {
      if (!signal.aborted) exporting.delete(own);
    }
  }

  // Capture a single login. Stale closures must never borrow a newer CSRF token.
  function session() {
    if (!token) throw new AccountError(401);
    const { signal } = scope;
    return {
      signal,
      scopeTag: binding,
      send: ((input, init) => {
        signal.throwIfAborted();
        const headers = new Headers(init?.headers);
        if (binding) headers.set("X-Session-Scope", binding);
        return send(input, { ...init, headers });
      }) satisfies typeof fetch,
      request: (path: string, method = "GET", body?: object, key?: string) =>
        request(signal, path, method, body, key),
      reserve(value: boolean) {
        if (signal.aborted) return;
        if (value && (exporting.size || reserved || saving.size)) throw new AccountError(409);
        reserved = value;
      },
      recheck: () => signal.aborted ? Promise.resolve(false) : refresh(true),
      end: () => { if (!signal.aborted) clear("signed-out"); },
      // A reader on the way out needs no notice that the session is over. The mark always comes off, also after a reload of the panel.
      leaving: (value: boolean) => { if (!value || !signal.aborted) memory.parting = value; },
      history: async (restart: boolean) => {
        signal.throwIfAborted();
        if (restart) historyPages.clear();
        const { file, more } = await exportPage("requests", true);
        const { items } = await file.text().then(JSON.parse);
        signal.throwIfAborted();
        return { more, items: items.map(({ id, operation, createdAt }: {
          id: string; operation: string; createdAt: string
        }) => ({ id, operation, createdAt })) as { id: string; operation: string; createdAt: string }[] };
      }
    };
  }

  /** The page lets go of the account. A last press that still waits for the answer to the one before it goes out now, in the name of its own login. */
  function leave(kind?: "signed-out") {
    for (const { value, sent, ask } of saving.values()) if (value !== sent) void ask(value).catch(() => {});
    clear(kind);
  }

  return { refresh, clear: leave, setCollected, exportPage, session, setHistory, renew: () => refresh(false, true),
    /** What a request in the name of this login carries. */
    login: (): Login => ({ csrf: token, tag: binding }) };
}
