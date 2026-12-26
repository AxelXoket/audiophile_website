import type { paths } from "./accounts.generated";
import { AccountError } from "./account.ts";

type Action = "/auth/login" | "/auth/register" | "/auth/verify-email" | "/auth/factor" | "/auth/password/forgot" | "/auth/password/reset";
// A new registration code has no body: the server knows the address from its own cookie.
export type Operation = { [P in Action]: {
  path: P; body: paths[P]["post"]["requestBody"]["content"]["application/json"]
} }[Action] | { path: "/auth/register/resend"; body?: undefined };

/** What each address answers when it worked, and where the page goes next. */
const answers = {
  "/auth/register": [202, "email"], "/auth/register/resend": [202, "email"], "/auth/password/forgot": [202, "reset"],
  "/auth/verify-email": [204, "login"], "/auth/password/reset": [204, "login"]
} as const;
/** The refusals that the page explains in its own words. Any other one is only a status. */
const reasons = ["account_not_found", "password_wrong", "username_taken", "email_taken", "mail_failed"] as const;
export type Reason = typeof reasons[number];
export class Refusal extends AccountError {
  readonly reason?: Reason;
  constructor(status: number, retryAfter: string | null, code: unknown) {
    super(status, retryAfter);
    this.reason = reasons.find(reason => reason === code);
  }
}
/** The name under which each address asks for a human check. */
const challenges: Partial<Record<Operation["path"], string>> = {
  "/auth/login": "login", "/auth/register": "register", "/auth/password/forgot": "forgot" };

export function broadcast() {
  if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel("account-change");
    channel.postMessage("refresh");
    channel.close();
  }
}

async function privateFetch(send: typeof fetch, path: string, signal: AbortSignal, init?: RequestInit, patience = 12000) {
  const res = await send(path, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(patience)]),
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
  const done = Object.hasOwn(answers, action.path) && answers[action.path as keyof typeof answers];
  const res = await privateFetch(send, action.path, signal, { method: "POST",
    headers: { "X-CSRF-Token": token, ...(action.body && { "Content-Type": "application/json" }) },
    body: action.body && JSON.stringify(action.body) },
    // A 202 comes after the mail has left. The server takes up to 18 seconds for that.
    done && done[0] === 202 ? 20000 : undefined);
  if (!res.ok) {
    const error = res.headers.get("content-type")?.split(";")[0] === "application/problem+json" ? await res.json().catch(() => null) : null;
    signal.throwIfAborted();
    if (res.status === 403 && challenges[action.path] && error?.code === "captcha_required" && error.action === challenges[action.path] &&
        typeof error.siteKey === "string" && error.siteKey)
      return { next: "captcha", action: error.action as string, siteKey: error.siteKey as string } as const;
    throw new Refusal(res.status, res.headers.get("retry-after"), error?.code);
  }
  if (done && res.status === done[0]) return { next: done[1] };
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

export type RegistrationField = "username" | "email" | "password" | "confirmation";

export function registrationError(fields: Record<RegistrationField, string>): RegistrationField | null {
  const { username, email, password, confirmation } = fields;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/.test(username.trim())) return "username";
  if (email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return "email";
  return passwordError(password, confirmation);
}

/** The rule a new password breaks, for a registration and for a reset alike. */
export function passwordError(password: string, confirmation: string): "password" | "confirmation" | null {
  const length = [...password].length;
  if (length < 15 || length > 256 || !password.trim() || new Set(password).size < 2) return "password";
  return confirmation === password ? null : "confirmation";
}

/** Minutes each step stays open in its history entry. A pending registration lives thirty, and a reset asks for its
 * new code inside the same step. */
export const stepMinutes = { email: 30, forgot: 30, reset: 30, factor: 5, "google-factor": 5, "google-check": 5 };
export type Checkpoint = keyof typeof stepMinutes;
/** A mailed code is good for ten minutes, and another may be asked for after one. */
export const codeLife = 600_000, codeGap = 60_000;

function readCheckpoint(value: unknown, now: number): { step: Checkpoint; live: boolean } | undefined {
  if (!value || typeof value !== "object" || !("step" in value) || !("time" in value)) return;
  const { step, time } = value;
  if (typeof step !== "string" || !Object.hasOwn(stepMinutes, step)) return;
  if (typeof time !== "number" || !Number.isSafeInteger(time) || time > now) return;
  // A reset counts from its last code, since each new one starts it again. The thirty minutes of a registration are fixed.
  const from = step === "reset" ? codeClock(value, now).sent : time;
  return { step: step as Checkpoint, live: now - from < stepMinutes[step as Checkpoint] * 60_000 };
}

/** When the last code left and when another may be asked for, as a history entry kept them. An entry without them
 * began with a code. A wait never ends later than the longest one the server gives. */
export function codeClock(value: unknown, now = Date.now()) {
  const kept: { time?: unknown; sent?: unknown; open?: unknown } = value && typeof value === "object" ? value : {};
  const moment = (found: unknown, latest: number) =>
    typeof found === "number" && Number.isSafeInteger(found) && found <= latest ? found : undefined;
  const sent = moment(kept.sent, now) ?? moment(kept.time, now) ?? now;
  return { sent, open: moment(kept.open, now + codeLife) ?? sent + codeGap };
}

// This is a display hint only. The server still validates its own short-lived HttpOnly ticket.
export function restoreCheckpoint(value: unknown, now = Date.now()): Checkpoint | undefined {
  const found = readCheckpoint(value, now);
  return found?.live ? found.step : undefined;
}

/** The step whose time ran out. The first form is back, and the page can say why. */
export function lapsedCheckpoint(value: unknown, now = Date.now()): Checkpoint | undefined {
  const found = readCheckpoint(value, now);
  return found && !found.live ? found.step : undefined;
}
