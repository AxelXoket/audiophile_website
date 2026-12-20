const recheckMs = 15_000;

// Charge the entire round trip against the server's remaining display time.
// This does not require the browser clock to agree with the server.
export function watchDisplay<T extends { remaining: number }>(
  read: (signal: AbortSignal) => Promise<T>,
  show: (page: T | null, error?: unknown) => void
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

  async function check() {
    if (suspended || active) return;
    const controller = active = new AbortController();
    const start = performance.now();
    const wall = Date.now();
    try {
      const page = await read(controller.signal);
      if (controller.signal.aborted) return;
      const elapsed = Math.max(performance.now() - start, Date.now() - wall);
      const left = Math.floor(page.remaining - elapsed);
      if (!(left > 0)) throw new Error("Expired catalog response");
      window.clearTimeout(expiry);
      expiry = window.setTimeout(() => {
        show(null);
        void check();
      }, left);
      if (left > recheckMs) refresh = window.setTimeout(check, recheckMs);
      show(page);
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
  resume();
  return () => {
    suspended = true;
    clear();
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", restore);
    document.removeEventListener("visibilitychange", visibility);
  };
}
