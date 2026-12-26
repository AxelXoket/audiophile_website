import type { components, operations } from "./accounts.generated";
import { AccountError, ReservationDeclined, check, createAccount, destination, exact, identifier, integer, member, researchId,
  preference, preferenceOptions, unique, uuid, validDate, watch, watchTopics } from "./account.ts";
import { broadcast } from "./access.ts";
import { evidenceLifetime, saleContext, states, validateJob, watchJob } from "./research.ts";

type Schema = components["schemas"];
type Session = ReturnType<ReturnType<typeof createAccount>["session"]>;
type SessionPage = operations["listMySessions"]["responses"][200]["content"]["application/json"];
type Watch = Schema["Watch"];
type Job = Schema["JobStatus"];
type Receipt = Schema["JobReceipt"];
type Request = Schema["ResearchQuestion"];
export const providerNames = {
  openrouter: "OpenRouter", claude: "Claude", openai: "OpenAI", gemini: "Gemini", deepseek: "DeepSeek"
} satisfies Record<Schema["ResearchProvider"], string>;

function knownProvider(value: unknown): value is Schema["ResearchProvider"] {
  return typeof value === "string" && Object.hasOwn(providerNames, value);
}
type WatchRow = Watch & { id: string; paused: boolean };

function key(value: unknown): value is string {
  return typeof value === "string" && uuid(value) && value !== "00000000-0000-0000-0000-000000000000";
}
function pathId(value: string) {
  check(key(value), 422);
  return value.toLowerCase();
}
const date = (x: unknown) => typeof x === "string" && validDate(x);
const fields = (row: object, allowed: string[]) => Object.keys(row).every(k => allowed.includes(k));

function validateWatch(item: Watch) {
  const clean = (id: string) => identifier(id) && id.length <= 128 && !/[\s\x00-\x1f\x7f]/.test(id);
  check(clean(item.variantId) && (item.alternative == null || (clean(item.alternative) &&
    item.alternative !== item.variantId)) && watch({ id: "00000000-0000-0000-0000-000000000000",
    seller: null, alternative: null, maximum: null, ...item }), 422);
}

export function questionFrom(form: FormData): Request {
  const field = (name: string) => String(form.get(name) ?? "").trim();
  const market = field("researchMarket").toUpperCase();
  const shipTo = field("researchShipTo").toUpperCase();
  const currency = field("researchCurrency").toUpperCase();
  const preferences: Schema["ListeningPreference"][] = [];
  for (const name of Object.keys(preferenceOptions) as (keyof typeof preferenceOptions)[]) {
    const importance = field(name + "Priority");
    if (!importance) continue;
    check(importance === "must" || importance === "prefer" || importance === "ignore", 422);
    const condition = importance === "ignore" ? {} :
      name === "weight" ? { maximumGrams: Number(field(name)) } : { value: field(name) };
    preferences.push({ field: name, importance, ...condition });
  }
  const provider = form.get("provider");
  check(provider === null || provider === "" || knownProvider(provider), 422);
  const result: Request = {
    ...(provider ? { provider } : {}),
    question: field("question"), lang: field("lang") === "tr" ? "tr" : "en",
    variantIds: field("variants").split(/\s+/).filter(Boolean),
    ...(preferences.length ? { preferences } : {}),
    ...(market || shipTo || currency ? { destination: { market, shipTo, currency } } : {}),
    ...(field("budget") ? { maximum: Number(field("budget")) } : {})
  };
  validateQuestion(result);
  return result;
}

type Allowance = NonNullable<Schema["ResearchLibrary"]["allowance"]>;

function validDefault(route: unknown) {
  return route === "local" || route === "openrouter";
}

function quote(operation: Receipt["operation"], body: Request, allowance: Allowance) {
  validateQuestion(body);
  const route = body.provider ?? allowance.defaultProvider;
  const ceilingMicros = operation === "research" ? allowance.researchCeilingMicros : allowance.assistantCeilingMicros;
  check(validDefault(allowance.defaultProvider) && integer(ceilingMicros, 1) &&
    (!body.provider || (operation === "research" && allowance.providers?.includes(body.provider))) &&
    (route === "local" || !body.preferences?.some(item => item.importance !== "ignore")), 409);
  return { ...body, confirmation: { route, ceilingMicros } };
}

function validateQuestion(body: Request) {
  const { question, lang, variantIds, preferences, maximum, confirmation } = body;
  if (confirmation !== undefined) {
    check(confirmation && fields(confirmation, ["route", "ceilingMicros"]) &&
      integer(confirmation.ceilingMicros, 1) &&
      (body.provider ? confirmation.route === body.provider : validDefault(confirmation.route)) &&
      (confirmation.route === "local" || !Array.isArray(preferences) ||
        preferences.every(p => p?.importance === "ignore")), 422);
  }
  check(fields(body, ["question","lang","variantIds","preferences","maximum","destination","provider","confirmation"]) &&
    (body.provider === undefined || knownProvider(body.provider)) &&
    typeof question === "string" && question.trim() && question.length <= 2000 &&
    (lang === undefined || lang === "en" || lang === "tr") &&
    (variantIds == null || (Array.isArray(variantIds) && variantIds.length <= 5 && unique(variantIds) &&
      variantIds.every(researchId))) &&
    (preferences == null || (Array.isArray(preferences) && preferences.length <= 12 &&
      preferences.every(preference) && unique(preferences.map(p => p.field)) &&
      (!body.provider || preferences.every(p => p.importance === "ignore")))) &&
    (body.destination == null || destination(body.destination)) &&
    (maximum == null || (typeof maximum === "number" && maximum > 0 && maximum <= 1e8 &&
      body.destination != null)), 422);
}

type Attempt = { path: string; key: string; body: string; operation: Receipt["operation"] };
export type RetryMemory = { saved?: { tag: string; attempt: Attempt } };

// Every method is bound to the same lifetime as the private account reader.
export function actions(session: Session, lock?: (busy: boolean) => void, memory?: RetryMemory) {
  const { signal } = session;
  const streams = new Map<string, AbortController>();
  let enrollment: string | undefined;
  // A visibility reset may interrupt a paid request after the server accepted it.
  if (memory && (!session.scopeTag || memory.saved?.tag !== session.scopeTag)) memory.saved = undefined;
  let pending = memory?.saved?.attempt;
  if (pending) {
    session.reserve(true);
    lock?.(true);
  }
  let submitting = false;
  signal.addEventListener("abort", () => {
    pending = enrollment = undefined;
    streams.clear();
  }, { once: true });

  async function request(path: string, method = "GET", body?: object, key?: string) {
    signal.throwIfAborted();
    try {
      return await session.request("/api/v1/" + path, method, body, key);
    } catch (error) {
      if (error instanceof AccountError && error.status === 403) {
        if (key && memory?.saved?.attempt.key === key) memory.saved = undefined;
        // A refusal leaves the session open: Premium ended, the write token is old, or the step wants a
        // fresh sign-in. Only a session the server closed signs the page out.
        await session.recheck();
      }
      throw error;
    }
  }

  async function data<T>(response: Response, statuses = [200]): Promise<T> {
    check(statuses.includes(response.status) &&
      response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json");
    const result = await response.json();
    signal.throwIfAborted();
    return result;
  }

  async function remove(path: string, method = "DELETE") {
    const response = await request(path, method);
    check(response.status === 204);
    signal.throwIfAborted();
  }

  async function submit() {
    check(pending && !submitting, 409);
    const attempt = pending;
    submitting = true;
    try {
      const response = await request(attempt.path, "POST", JSON.parse(attempt.body), attempt.key);
      const result = await data<Receipt>(response, [200, 202]);
      check(key(result?.id) && result.operation === attempt.operation &&
        response.headers.get("location") === "/api/v1/research/" + result.id);
      pending = undefined;
      return result;
    } catch (error) {
      if (error instanceof ReservationDeclined ||
          (error instanceof AccountError && error.status < 500 && error.status !== 429)) pending = undefined;
      throw error;
    } finally {
      submitting = false;
      if (!pending && !signal.aborted) {
        if (memory?.saved?.attempt === attempt) memory.saved = undefined;
        session.reserve(false);
        lock?.(false);
      }
    }
  }

  function begin(path: string, body: object, operation: Receipt["operation"]) {
    signal.throwIfAborted();
    check(!pending, 409);
    const attempt = { path, body: JSON.stringify(body), operation, key: crypto.randomUUID() };
    session.reserve(true);
    lock?.(true);
    pending = attempt;
    if (memory && session.scopeTag) memory.saved = { tag: session.scopeTag, attempt };
    return submit();
  }

  async function readJob(id: string) {
    const expected = pathId(id);
    const start = Date.now();
    const response = await request("research/" + expected);
    const job = validateJob(await data<Job>(response), expected);
    if (!job.report && !job.reassessment) return {job,remaining:evidenceLifetime(job,start)};
    // HTTP dates have second precision. Reject formats that Date.parse silently repairs.
    const stamp = response.headers.get("Date");
    const server = Date.parse(stamp ?? "");
    const trusted = Number.isFinite(server) && new Date(server).toUTCString() === stamp;
    const remaining = trusted ? evidenceLifetime(job,Math.max(start,server + 1000)) : 0;
    if (remaining > 0) return {job,remaining};
    const summary = {...job,report:null};
    delete summary.reassessment;
    return {job:summary,remaining:0};
  }

  function stop(id: string) {
    streams.get(id)?.abort();
    streams.delete(id);
  }

  return {
    signal,
    history: session.history,
    async eraseHistory(id: string) {
      await remove("history/" + pathId(id));
      stop(id.toLowerCase());
    },
    async leave(mode: "current" | "all" | "erase") {
      check(member(mode, ["current", "all", "erase"]), 422);
      session.leaving(true);
      try {
        await remove(mode === "current" ? "logout" : mode === "all" ? "sessions" : "me",
          mode === "current" ? "POST" : "DELETE");
        session.end();
      } finally { session.leaving(false); }
      broadcast();
    },
    async sessions(page = 1) {
      check(integer(page, 1) && page <= 2147483647, 422);
      const row = await data<SessionPage>(await request("sessions?page=" + page));
      check(exact(row, ["items","hasMore"]) && typeof row.hasMore === "boolean" && Array.isArray(row.items) &&
        row.items.length <= 25 && row.items.every(i => exact(i, ["current","issuedAt","expiresAt","mobile"]) &&
          typeof i.current === "boolean" && (i.mobile === null || typeof i.mobile === "boolean") &&
          date(i.expiresAt) && (i.issuedAt === null || date(i.issuedAt))) &&
          row.items.filter(i => i.current).length <= 1);
      return row;
    },
    /** Whether two-step sign-in is on. */
    async twoStep() {
      const result = await data<{ enabled: boolean }>(await request("authenticator"));
      check(exact(result, ["enabled"]) && typeof result.enabled === "boolean");
      return result.enabled;
    },
    async setup() {
      enrollment = undefined;
      const result = await data<{ uri: string; enrollment: string }>(await request("authenticator/setup", "POST"));
      check(typeof result?.uri === "string" && URL.canParse(result.uri) &&
        typeof result.enrollment === "string" && result.enrollment.length > 0 && result.enrollment.length < 1024);
      const uri = new URL(result.uri);
      const secret = uri.searchParams.get("secret");
      check(uri.protocol === "otpauth:" && uri.host === "totp" && !uri.username && !uri.password &&
        secret && /^[A-Z2-7]{32}$/.test(secret) && uri.searchParams.getAll("secret").length === 1 &&
        uri.searchParams.get("algorithm") === "SHA1" && uri.searchParams.get("digits") === "6" &&
        uri.searchParams.get("period") === "30");
      enrollment = result.enrollment;
      return secret;
    },
    async confirm(code: string) {
      check(enrollment && /^[0-9]{6}$/.test(code), 422);
      const result = await data<{ recoveryCodes: string[] }>(
        await request("authenticator/confirm", "POST", { enrollment, code }));
      enrollment = undefined;
      const codes = result?.recoveryCodes;
      check(Array.isArray(codes) && codes.length === 8 && unique(codes) &&
        codes.every(v => typeof v === "string" && /^[0-9A-F]{32}$/.test(v)));
      return codes;
    },
    async watches() {
      const rows = await data<WatchRow[]>(await request("watchlist"));
      check(Array.isArray(rows) && rows.every(row => {
        if (!row || !key(row.id) || typeof row.paused !== "boolean") return false;
        const { paused, ...entry } = row;
        return watch({ seller: null, maximum: null, alternative: null, ...entry });
      }) && unique(rows.map(row => row.id)));
      return rows;
    },
    async saveWatch(item: Watch) {
      validateWatch(item);
      const result = await data<{ id: string }>(await request("watchlist", "POST", item), [200, 201]);
      check(key(result?.id));
      return result.id;
    },
    removeWatch: (id: string) => remove("watchlist/" + pathId(id)),
    async notifications() {
      const rows = await data<Schema["Notification"][]>(await request("notifications"));
      check(Array.isArray(rows) && rows.every(row => key(row?.id) && key(row.watchId) &&
        typeof row.read === "boolean" && identifier(row.variantId) && member(row.topic, watchTopics) &&
        date(row.occurredAt) && destination(row.destination) && identifier(row.details?.source) &&
        saleContext(row.details.condition, row.details.url) &&
        saleContext(row.details.alternativeCondition, row.details.alternativeUrl)) &&
        unique(rows.map(row => row.id)));
      return rows;
    },
    markRead: (id: string) => remove("notifications/" + pathId(id) + "/read", "PUT"),
    async library(before?: string) {
      const page = await data<Schema["ResearchLibrary"]>(await request("research" +
        (before === undefined ? "" : "?before=" + pathId(before))));
      check(page && Array.isArray(page.items) && page.items.length <= 20 &&
        page.items.every(row => key(row?.id) && member(row.state, states) && date(row.createdAt)) &&
        unique(page.items.map(row => row.id)) && (page.next === null || key(page.next) && page.next !== before));
      const a = page.allowance;
      check(a === null || (a && date(a.asOf) && integer(a.researchCeilingMicros, 1) &&
        integer(a.dailyRemainingMicros) && integer(a.monthlyRemainingMicros) && integer(a.openSlots) && a.openSlots <= 100));
      if (a && (a.defaultProvider !== undefined || a.assistantCeilingMicros !== undefined))
        check(validDefault(a.defaultProvider) && integer(a.assistantCeilingMicros, 1) &&
          a.assistantCeilingMicros <= a.researchCeilingMicros);
      if (a?.providers !== undefined)
        check(Array.isArray(a.providers) && a.providers.every(knownProvider) && unique(a.providers));
      return page;
    },
    scopeTag: session.scopeTag,
    readJob,
    async job(id: string) {
      return (await readJob(id)).job;
    },
    quote,
    start(operation: Receipt["operation"], body: Request) {
      check(operation === "research" || operation === "assistant", 422);
      validateQuestion(body);
      check(operation === "research" || body.provider === undefined, 422);
      return begin(operation === "research" ? "research" : "assistant/messages", body, operation);
    },
    renew(id: string, ceilingMicros: number) {
      check(integer(ceilingMicros, 1), 422);
      return begin("research/" + pathId(id) + "/refresh", { ceilingMicros }, "research");
    },
    retry: submit,
    canRetry: () => !!pending && !submitting && !signal.aborted,
    async cancel(id: string) {
      await remove("research/" + pathId(id));
      stop(id.toLowerCase());
    },
    stop,
    async follow(id: string, receive: Parameters<typeof watchJob>[2], after = 0) {
      id = pathId(id);
      stop(id);
      const controller = new AbortController();
      streams.set(id, controller);
      try {
        await watchJob(id, AbortSignal.any([signal, controller.signal]), receive, session.send, after);
      } catch (error) {
        if (error instanceof AccountError && error.status === 401) session.end();
        if (error instanceof AccountError && error.status === 403) await session.recheck();
        throw error;
      } finally {
        if (streams.get(id) === controller) streams.delete(id);
      }
    }
  };
}
