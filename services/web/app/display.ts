import { unchanged, type Asked } from "./catalog.ts";

const recheckMs = 15_000;
/** With less than this left, a check reads everything again and the content gets a new deadline. An outage then has four tries before the old one. */
const renewMs = 60_000;

/** Keeps the room of a part of the page whose content is read again, so nothing around it moves meanwhile. */
export const hold = (box: HTMLElement | null | undefined, on: boolean, height = box?.offsetHeight) => { if (box) box.style.minHeight = on ? height + "px" : ""; };

/** The code of a row that stands for one thing, a model or a comment. */
const code = (row: any): unknown => row?.variant?.id ?? row?.id;
/** `next` with every part that `known` has already taken from there. An answer that brings nothing new comes back as `known` itself. A row
 * with a code is found by it, so the rows after one that left stay the same. */
export function share<T>(known: unknown, next: T): T {
  if (!known || !next || typeof known !== "object" || typeof next !== "object" || Array.isArray(known) !== Array.isArray(next)) return next;
  const old = known as Record<string, unknown>, keys = Object.keys(next);
  const rows = Array.isArray(known) ? new Map(known.map(row => [code(row), row])) : undefined;
  const twin = (key: string) => { const id = rows && code(next[key as keyof T]); return id === undefined ? old[key] : rows!.get(id); };
  const parts = keys.map(key => [key, share(twin(key), next[key as keyof T])] as const);
  if (keys.length === Object.keys(old).length && parts.every(([key, part]) => key in old && Object.is(part, old[key]))) return known as T;
  return (Array.isArray(next) ? parts.map(([, part]) => part) : Object.fromEntries(parts)) as T;
}

const status = (error: unknown) => typeof error === "object" && error && "status" in error ? Number(error.status) : 0;
/** An answer about the content itself, such as a missing product. A lost connection, an outage and a busy server say nothing of it. */
export const told = (error: unknown) => status(error) >= 400 && status(error) < 500 && status(error) !== 429;

/**
 * Shows what `read` brings and asks every fifteen seconds whether it still holds. `show` hears of news alone, so an answer that says the same
 * again draws nothing. The content leaves at its deadline, with an answer that takes it back and before the browser freezes the page.
 * A hidden tab and a failed check take nothing back.
 * The answer of this function ends the watch. Its `again` asks at once. With `doubt` the content that is shown does not outlive a failure,
 * and `known` is what the page shows meanwhile, when that is no longer what the last read brought.
 */
export function watchDisplay<T extends { remaining: number; asked?: Asked; snapshot?: string; partial?: boolean }>(
  read: (signal: AbortSignal) => Promise<T>,
  show: (page: T | null, error?: unknown) => void,
  // What the document came with, and the milliseconds since it was asked for. It counts as the first answer.
  first?: { page: T; spent: number },
  // A private report leaves with its tab and with any failed check.
  strict = false
) {
  let active: AbortController | undefined;
  let refresh: number | undefined;
  let expiry: number | undefined;
  let suspended = true;
  let shown: T | undefined;
  // The catalog said that the content has changed. Until the new one is here, nothing vouches for the old.
  let doubted = false;
  // Not every clock goes on while the computer sleeps, so the first of the two decides.
  let ends = { tick: 0, wall: 0 };
  const left = () => Math.min(ends.tick - performance.now(), ends.wall - Date.now());

  function pause() {
    suspended = true;
    window.clearTimeout(refresh);
    active?.abort();
    active = undefined;
  }

  function leave(error?: unknown) {
    window.clearTimeout(expiry);
    shown = undefined;
    doubted = false;
    show(null, error);
  }

  function later(ms = recheckMs) {
    window.clearTimeout(refresh);
    refresh = window.setTimeout(check, ms);
  }

  // Charge the entire round trip against the server's remaining display time.
  // This does not require the browser clock to agree with the server.
  function take(page: T, spent: number, next = recheckMs) {
    const rest = Math.floor(page.remaining - spent);
    if (!(rest > 0)) throw new Error("Expired catalog response");
    window.clearTimeout(expiry);
    expiry = window.setTimeout(() => {
      leave();
      void check();
    }, rest);
    ends = { tick: performance.now() + rest, wall: Date.now() + rest };
    doubted = false;
    if (rest > next) later(next);
    // The deadline and the tags of the answers belong to this clock. They are no news.
    const last = shown, known = last && Object.fromEntries(Object.keys(page).map(key =>
      [key, (key === "remaining" || key === "asked" ? page : last)[key as keyof T]])) as unknown as T;
    shown = share(known, page);
    if (!known || known !== shown) show(shown);
  }

  async function check() {
    if (suspended || active) return;
    window.clearTimeout(refresh);
    const controller = active = new AbortController(), { signal } = controller;
    try {
      const still = shown?.asked && !doubted && left() > renewMs ? await unchanged(shown.asked, signal) : undefined;
      if (signal.aborted) return;
      if (still) return later();
      const another = doubted;
      doubted ||= still === false;
      const start = performance.now(), wall = Date.now();
      // The catalog can change between the parts of one read, and the next read finds them together again. One lost answer
      // does not take a page away that has just changed either.
      const page = await read(signal).catch(error => {
        if (signal.aborted || status(error) !== 409 && (!doubted || told(error))) throw error;
        return read(signal);
      });
      if (signal.aborted) return;
      // A part beside the content did not come. What is shown has it and still holds, so it waits for a whole answer while there is time for one.
      if (page.partial && shown && !another && page.snapshot === shown.snapshot && left() > 2 * recheckMs) { doubted = false; return later(); }
      take(page, Math.max(performance.now() - start, Date.now() - wall));
    } catch (error) {
      if (signal.aborted) return;
      if (!shown || doubted || strict || told(error)) leave(error);
      later();
    } finally {
      if (active === controller) active = undefined;
    }
  }

  function hide() {
    pause();
    leave();
  }
  function resume() {
    if (document.hidden || !suspended) return;
    // Nobody saw a hidden page, and its timers may have been late.
    if (shown && left() <= 0) leave();
    suspended = false;
    void check();
  }
  function visibility() {
    if (!document.hidden) resume();
    else if (strict) hide();
    else pause();
  }
  function restore(event: PageTransitionEvent) {
    if (event.persisted && !suspended) hide();
    resume();
  }

  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", restore);
  document.addEventListener("visibilitychange", visibility);
  if (first && first.page.remaining - first.spent >= 1) {
    suspended = document.hidden;
    take(first.page, first.spent, Math.max(0, recheckMs - first.spent));
  } else resume();
  return Object.assign(() => {
    pause();
    window.clearTimeout(expiry);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", restore);
    document.removeEventListener("visibilitychange", visibility);
  }, {
    /** What is shown leaves at once and is read again. As after any change of the catalog, one lost answer is asked for once more. */
    drop() {
      if (shown) leave();
      doubted = true;
      this.again();
    },
    again(doubt = false, known?: T) {
      if (known && shown) shown = known;
      if (suspended) return;
      // What is on its way was asked before the news.
      active?.abort();
      active = undefined;
      doubted ||= doubt && !!shown;
      void check();
    }
  });
}
