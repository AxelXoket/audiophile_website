import type { components, paths } from "./accounts.generated";

type Schema = components["schemas"];
type Account = Schema["Membership"];
type Period = Schema["SubscriptionStatus"];
type Item = Schema["Items"][number];
export type Section = Schema["AccountExport"]["section"];
type ReadPath = Extract<keyof paths, "/api/v1/me" | "/api/v1/collection" |
  "/api/v1/membership" | "/api/v1/membership/sales" | "/api/v1/preferences/chat-history">;

export type Panel =
  | { kind: "loading" | "signed-out" | "unavailable" }
  | {
      kind: "member";
      period: Period | null;
      collection: Item[] | null;
      sales: "closed" | "unavailable";
      save: boolean | null;
    };

export class AccountError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Account request did not complete");
    this.status = status;
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function validDate(text: string): boolean {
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

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function member(value: unknown, allowed: string[]): value is string {
  return typeof value === "string" && allowed.includes(value);
}

function identifier(value: unknown) {
  return typeof value === "string" && value.length > 0 && [...value].length <= 128;
}

function uuid(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

function destination(value: unknown) {
  return exact(value, ["market", "shipTo", "currency"]) &&
    typeof value.market === "string" && /^[A-Z]{2}$/.test(value.market) &&
    typeof value.shipTo === "string" && /^[A-Z]{2}$/.test(value.shipTo) &&
    typeof value.currency === "string" && /^[A-Z]{3}$/.test(value.currency);
}

function watch(value: unknown): boolean {
  if (!exact(value, ["id", "topic", "variantId", "seller", "alternative", "maximum", "destination"]) ||
      !uuid(value.id) || !identifier(value.variantId) || !destination(value.destination) ||
      !member(value.topic, ["price", "restock", "alternative", "launch", "update", "issue",
        "firmware", "promotion-start", "promotion-end"])) return false;
  const { seller, alternative, maximum, topic } = value;
  if (seller !== null && (typeof seller !== "string" || !/^[a-zA-Z0-9_.-]{1,128}$/.test(seller))) return false;
  if (topic === "alternative" ? !identifier(alternative) : alternative !== null) return false;
  // Multiplying a valid decimal such as 0.0003 by 10000 can round below an integer.
  return topic === "price" ? typeof maximum === "number" && maximum > 0 && maximum <= 1e9 &&
    maximum === Number(maximum.toFixed(4)) : maximum === null;
}

const listeningContexts = ["unspecified", "commute", "studio", "office", "home", "exercise", "glasses",
  "foam-tips", "silicone-tips", "stock-pads", "replacement-pads", "long-term"];
const listeningFields = ["bass", "vocals", "treble", "soundstage", "comfort", "isolation", "leakage", "fit"];

function preference(row: unknown): boolean {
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
  const values = field === "form" ? ["in-ear", "over-ear", "on-ear", "wireless-in-ear"] :
    field === "driver" ? ["planar", "dynamic", "armature", "electrostatic", "hybrid"] :
    field === "enclosure" ? ["open", "closed", "semi-open"] :
    member(field, listeningFields) ? listeningContexts : null;
  return values !== null && (ignore ? value == null : member(value, values));
}

function distinct(values: unknown, valid: (value: unknown) => boolean): boolean {
  if (!Array.isArray(values) || !values.every(valid)) return false;
  // Preference objects compare by value even if the wire order of their keys differs.
  return new Set(values.map(value => object(value) ? JSON.stringify(value, Object.keys(value).sort()) : value)).size === values.length;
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
    distinct(variantIds, id => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id)) &&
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
    case "watches": return items.every(watch);
    case "requests": return items.every(requestRecord);
    default: return false;
  }
}

// Preserve the exact download bytes. A repeated JSON key must not hide a second value in them.
async function readAttachment(file: Blob): Promise<unknown> {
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

export function createAccount(send: typeof fetch, render: (view: Panel) => void) {
  let scope = new AbortController();
  let token = "";
  let writing = false;
  const cursors = new Map<Section, { after: string; seen: Set<string> }>();

  function clear(kind: "loading" | "signed-out" | "unavailable" = "loading") {
    scope.abort();
    scope = new AbortController();
    cursors.clear();
    token = "";
    writing = false;
    render({ kind });
  }

  async function request(signal: AbortSignal, path: string, method = "GET", body?: object) {
    const headers = new Headers({ Accept: "application/json" });
    if (body) headers.set("Content-Type", "application/json");
    if (method !== "GET") headers.set("X-CSRF-Token", token);
    const response = await send(path, { method, signal, headers, credentials: "same-origin",
      mode: "same-origin", redirect: "error", cache: "no-store", body: body && JSON.stringify(body) });
    signal.throwIfAborted();
    if (response.status === 401) {
      clear("signed-out");
      throw new AccountError(401);
    }
    if (!response.ok) throw new AccountError(response.status);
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

  async function refresh() {
    clear();
    const { signal } = scope;
    const session = account(await read(signal, "/api/v1/me"));
    if (signal.aborted) return false;
    if (!session) {
      clear("unavailable");
      return false;
    }
    const [status, items, sales, preference] = await Promise.all([
      read(signal, "/api/v1/membership"), read(signal, "/api/v1/collection"),
      read(signal, "/api/v1/membership/sales"), read(signal, "/api/v1/preferences/chat-history")
    ]);
    if (signal.aborted) return false;
    token = session.csrfToken;
    render({
      kind: "member", period: period(status, session.plan), collection: collection(items),
      sales: object(sales) && sales.available === false && Array.isArray(sales.prices) &&
        sales.prices.length === 0 ? "closed" : "unavailable",
      save: object(preference) && typeof preference.save === "boolean" ? preference.save : null
    });
    return !signal.aborted;
  }

  async function write(path: string, method: "DELETE" | "PUT", body?: { save: boolean }) {
    if (!token || writing) return false;
    writing = true;
    const { signal } = scope;
    try {
      const response = await request(signal, path, method, body);
      if (body) {
        const result = await json(response);
        if (!object(result) || result.save !== body.save) throw new AccountError(503);
      } else if (response.status !== 204) throw new AccountError(503);
      signal.throwIfAborted();
      return await refresh();
    } catch (error) {
      if (signal.aborted) return false;
      if (error instanceof AccountError && error.status === 403 && !await refresh()) return false;
      throw error;
    } finally {
      if (!signal.aborted) writing = false;
    }
  }

  function setCollected(id: string, saved: boolean) {
    if (!id || id === "." || id === ".." || /[\\/\0]/.test(id)) throw new AccountError(422);
    return write("/api/v1/collection/" + encodeURIComponent(id), saved ? "PUT" : "DELETE");
  }

  async function exportPage(section: Section) {
    if (!token) throw new AccountError(401);
    if (writing) throw new AccountError(429);
    const { signal } = scope;
    const cursor = cursors.get(section);
    const seen = cursor?.seen ?? new Set<string>();
    writing = true;
    try {
      const response = await request(signal, "/api/v1/export", "POST", { section, after: cursor?.after });
      if (response.headers.get("content-disposition") !== "attachment; filename=account.json") {
        throw new AccountError(503);
      }
      requireJson(response);
      const file = await response.blob();
      const page = await readAttachment(file);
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
      if (next === null) cursors.delete(section);
      else cursors.set(section, { after: next, seen: seen.add(next) });
      return { file, more: next !== null };
    } catch (error) {
      if (signal.aborted && !(error instanceof AccountError && error.status === 401)) signal.throwIfAborted();
      if (error instanceof AccountError) {
        if (error.status === 409) cursors.delete(section);
        if (error.status === 403) clear("signed-out");
        throw error;
      }
      throw new AccountError(503);
    } finally {
      if (!signal.aborted) writing = false;
    }
  }

  return { refresh, clear, setCollected, exportPage,
    setHistory: (save: boolean) => write("/api/v1/preferences/chat-history", "PUT", { save }) };
}
