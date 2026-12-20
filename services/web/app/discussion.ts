import { exact, integer, uuid, validDate } from "./account.ts";
import type { components } from "./accounts.generated";

type Schemas = components["schemas"];
export type Comment = Schemas["GuestMessage"] | Schemas["MemberMessage"];
export type Thread = Schemas["GuestThread"] | Schemas["MemberThread"];
type Session = { csrf: string; tag: string };
type Write = { method: "PUT" | "DELETE"; id: string; like: boolean; report?: boolean } |
  { method: "POST"; body: Schemas["PostedComment"] };

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid discussion response");
}

export function readThread(value: unknown, member: boolean, parent: string | null): Thread {
  const pen = (name: unknown) => typeof name === "string" && [...name].length >= 2 && [...name].length <= 32;
  check(exact(value, member ? ["items", "next", "myName", "remainingMs"] : ["items", "next"]));
  check(!member || integer(value.remainingMs, 1) && Number(value.remainingMs) <= 60000);
  check(!member || value.myName === null || pen(value.myName));
  check(Array.isArray(value.items) && value.items.length <= 25);
  const ids = new Set();
  const keys = ["id", "text", "parent", "createdAt", "likes", "replies"];
  if (member) keys.push("name", "mine", "liked");
  for (const item of value.items) {
    check(exact(item, keys) && uuid(item.id) && !ids.has(item.id) && item.id !== parent &&
      item.parent === parent && typeof item.createdAt === "string" && validDate(item.createdAt) &&
      typeof item.text === "string" && item.text.trim() && [...item.text].length <= 2000 &&
      integer(item.likes) && integer(item.replies));
    check(!member || pen(item.name) && typeof item.mine === "boolean" && typeof item.liked === "boolean");
    ids.add(item.id);
  }
  check(value.next === null || value.items.length === 25 && value.next === value.items.at(-1).id);
  return value as Thread;
}

export function discussion(product: string, send: typeof fetch, lifetime: AbortSignal, expired?: () => void) {
  const scope = new AbortController();
  const signal = AbortSignal.any([lifetime, scope.signal]);
  let timer: ReturnType<typeof setTimeout>;
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  const path = "comments/" + encodeURIComponent(product);
  let session: Session | undefined;
  async function call(route: string, change?: Write) {
    signal.throwIfAborted();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    const headers = new Headers();
    if (session) headers.set("X-Session-Scope", session.tag);
    if (change) {
      check(session);
      headers.set("X-CSRF-Token", session.csrf);
      if (change.method === "POST") headers.set("Content-Type", "application/json");
    }
    const response = await send("/api/v1/" + route, { method: change?.method ?? "GET", headers,
      body: change?.method === "POST" ? JSON.stringify(change.body) : undefined,
      signal: deadline, credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store" });
    deadline.throwIfAborted();
    if (response.status === 401 && route !== "me") scope.abort();
    signal.throwIfAborted();
    check(response.headers.get("cache-control")?.split(",").some(v => v.trim() === "no-store"));
    return response;
  }
  async function read(response: Response) {
    check(response.status === 200 && response.headers.get("content-type")?.split(";")[0] === "application/json");
    const result: unknown = await response.json();
    signal.throwIfAborted();
    return result;
  }
  return {
    get closed() { return signal.aborted; },
    close() { scope.abort(); },
    async begin() {
      const reply = await call("me");
      if (reply.status === 401) { session = undefined; return; }
      const data = await read(reply);
      const tag = reply.headers.get("X-Session-Scope");
      check(tag && /^[A-F0-9]{64}$/.test(tag) && exact(data, ["csrfToken","plan"]) &&
        typeof data.csrfToken === "string" && data.csrfToken.length > 0);
      session = { csrf: data.csrfToken, tag };
    },
    async list(parent: string | null, after: string | null) {
      const query = new URLSearchParams();
      if (parent) query.set("parent", parent);
      if (after) query.set("after", after);
      const route = (session ? "member-" : "") + path + (query.size ? "?" + query : "");
      const start = performance.now();
      const wall = Date.now();
      const page = readThread(await read(await call(route)), !!session, parent);
      if ("remainingMs" in page && expired) {
        const left = page.remainingMs - Math.ceil(Math.max(performance.now() - start, Date.now() - wall));
        const expire = () => { scope.abort(); expired(); };
        clearTimeout(timer);
        if (left <= 0) { expire(); signal.throwIfAborted(); }
        else timer = setTimeout(expire, left);
      }
      return page;
    },
    async write(change: Write) {
      const url = change.method === "POST" ? path :
        path + "/" + encodeURIComponent(change.id) + (change.report ? "/report" : change.like ? "/like" : "");
      const response = await call(url, change);
      if (response.status === 409) return false;
      check(response.status === (change.method === "POST" ? 201 : 204));
      return true;
    }
  };
}
