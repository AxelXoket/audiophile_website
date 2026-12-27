const recheckMs = 15_000;

// Charge the entire round trip against the server's remaining display time.
// This does not require the browser clock to agree with the server.
export function watchDisplay<T extends { remaining: number }>(
  read: (signal: AbortSignal) => Promise<T>,
  show: (page: T | null, error?: unknown) => void,
  // What the document came with, and the milliseconds since it was asked for. It counts as the first answer.
  first?: { page: T; spent: number }
) {
  let active: AbortController | undefined;
  let refresh: number | undefined;
  let expiry: number | undefined;
  let suspended = true;

  function clear() {
    window.clearTimeout(expiry);
    window.clearTimeout(refresh);
    active?.abort();
    active = undefined;
  }

  function take(page: T, spent: number, next = recheckMs) {
    const left = Math.floor(page.remaining - spent);
    if (!(left > 0)) throw new Error("Expired catalog response");
    window.clearTimeout(expiry);
    expiry = window.setTimeout(() => {
      show(null);
      void check();
    }, left);
    if (left > next) refresh = window.setTimeout(check, next);
    show(page);
  }

  async function check() {
    if (suspended || active) return;
    const controller = active = new AbortController();
    const start = performance.now();
    const wall = Date.now();
    try {
      const page = await read(controller.signal);
      if (controller.signal.aborted) return;
      take(page, Math.max(performance.now() - start, Date.now() - wall));
    } catch (error) {
      if (controller.signal.aborted) return;
      window.clearTimeout(expiry);
      show(null, error);
      refresh = window.setTimeout(check, recheckMs);
    } finally {
      if (active === controller) active = undefined;
    }
  }

  function hide() {
    suspended = true;
    clear();
    show(null);
  }
  function resume() {
    if (document.hidden || !suspended) return;
    suspended = false;
    void check();
  }
  function visibility() {
    if (document.hidden) hide();
    else resume();
  }
  function restore(event: PageTransitionEvent) {
    if (event.persisted && !suspended) hide();
    resume();
  }

  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", restore);
  document.addEventListener("visibilitychange", visibility);
  if (first && !document.hidden && first.page.remaining - first.spent >= 1) {
    suspended = false;
    take(first.page, first.spent, Math.max(0, recheckMs - first.spent));
  } else resume();
  return () => {
    suspended = true;
    clear();
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", restore);
    document.removeEventListener("visibilitychange", visibility);
  };
}
