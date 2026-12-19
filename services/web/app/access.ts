import type { paths } from "./accounts.generated";
import { AccountError } from "./account.ts";

type Action = "/auth/login" | "/auth/register" | "/auth/verify-email" | "/auth/factor";
type Operation = { [P in Action]: {
  path: P; body: paths[P]["post"]["requestBody"]["content"]["application/json"]
} }[Action];

export function broadcast() {
  if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel("account-change");
    channel.postMessage("refresh");
    channel.close();
  }
}

async function privateFetch(send: typeof fetch, path: string, signal: AbortSignal, init?: RequestInit) {
  const res = await send(path, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    mode: "same-origin", credentials: "same-origin", cache: "no-store", redirect: "error" });
  signal.throwIfAborted();
  if (!res.headers.get("cache-control")?.split(",").some(v => v.trim().toLowerCase() === "no-store"))
    throw new AccountError(503);
  return res;
}

async function preflight(send: typeof fetch, path: "/auth/session" | "/api/v1/me", signal: AbortSignal) {
  const res = await privateFetch(send, path, signal);
  if (res.status !== 200) throw new AccountError(res.status);
  if (res.headers.get("content-type")?.split(";")[0] !== "application/json") throw new AccountError(503);
  const value = await res.json();
  signal.throwIfAborted();
  if (!value || typeof value.csrfToken !== "string" || !value.csrfToken.trim()) throw new AccountError(503);
  return value.csrfToken as string;
}

export async function signInOptions(send: typeof fetch, signal: AbortSignal) {
  const response = await privateFetch(send, "/auth/session", signal);
  if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0] !== "application/json")
    throw new AccountError(response.ok ? 503 : response.status);
  const result = await response.json();
  signal.throwIfAborted();
  if (typeof result?.google !== "boolean" || typeof result.csrfToken !== "string" || !result.csrfToken.trim())
    throw new AccountError(503);
  const challengeSiteKey = typeof result.challengeSiteKey === "string" && result.challengeSiteKey.trim() || null;
  return { google: result.google as boolean, csrfToken: result.csrfToken as string, challengeSiteKey };
}

// Never retry a credential submission or a one-time code implicitly.
export async function authenticate(send: typeof fetch, action: Operation, signal: AbortSignal, navigate = false) {
  const token = await preflight(send, "/auth/session", signal);
  const res = await privateFetch(send, action.path, signal, { method: "POST",
    headers: { "X-CSRF-Token": token, "Content-Type": "application/json" }, body: JSON.stringify(action.body) });
  if (res.status === 403 && res.headers.get("content-type")?.split(";")[0] === "application/problem+json") {
    const error = await res.json();
    signal.throwIfAborted();
    if ((action.path === "/auth/register" || action.path === "/auth/login") && error?.code === "captcha_required" && error.action === action.path.slice(6) &&
        typeof error.siteKey === "string" && error.siteKey)
      return { next: "captcha", action: error.action as string, siteKey: error.siteKey as string } as const;
  }
  if (!res.ok) throw new AccountError(res.status, res.headers.get("retry-after"));
  if (action.path === "/auth/register" && res.status === 202) return { next: "email" } as const;
  if (action.path === "/auth/verify-email" && res.status === 204) return { next: "login" } as const;
  if (action.path === "/auth/login" && res.status === 202) {
    const value = await res.json();
    signal.throwIfAborted();
    if (value?.next === "authenticator") return { next: "authenticator" } as const;
  }
  if ((action.path === "/auth/login" || action.path === "/auth/factor") && res.status === 204) {
    broadcast();
    if (!navigate) await preflight(send, "/api/v1/me", signal);
    return { next: "member" } as const;
  }
  throw new AccountError(503);
}
