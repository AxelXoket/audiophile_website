import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { CatalogError } from "./catalog";
import { watchDisplay } from "./display";

type Route = { lang?: string; id?: string };

/** The entry of this page in the history of the tab. Back and a reload find the same one. */
function visit(): string {
  if (!history.state?.visit) history.replaceState({ ...history.state, visit: crypto.randomUUID() }, "");
  return history.state.visit;
}
/** Where the reader stood in the last visits of this tab, the newest one last. No address is kept. */
function places(): [string, number][] {
  try { return JSON.parse(sessionStorage.getItem("catalog.places") ?? "[]"); } catch { return []; }
}
function keepPlace(top: number) {
  try { sessionStorage.setItem("catalog.places", JSON.stringify([...places().filter(([id]) => id !== visit()), [visit(), top]].slice(-50))); }
  catch { /* A restricted tab starts each page at its top. */ }
}
/** The place on this page, for a reader who came back to it. A link opens a page at its top, also from the page itself. */
function keptPlace() {
  const id = visit(), [opened] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return opened?.type === "navigate" ? undefined : places().find(([known]) => known === id)?.[1];
}
/** Go to a place of the page. The comments come after the rest, so the page may still grow until the place is there. A move of the reader ends the wait. */
function goTo(top: number) {
  const way = new AbortController(), { signal } = way;
  const grown = new ResizeObserver(() => { scrollTo({ top, behavior: "instant" }); if (Math.abs(scrollY - top) <= 1) way.abort(); });
  signal.addEventListener("abort", () => grown.disconnect());
  for (const move of ["wheel", "touchstart", "pointerdown", "keydown"]) addEventListener(move, () => way.abort(), { signal, passive: true });
  setTimeout(() => way.abort(), 5000);
  scrollTo({ top, behavior: "instant" });
  grown.observe(document.body);
  return signal;
}

export function useCatalog<T extends { ok: true; remaining: number }>(
  initial: NoInfer<T> | { ok: false; restart?: string },
  params: Route,
  read: (origin: string, url: URL, params: Route, signal: AbortSignal) => Promise<T>
) {
  const restart = initial.ok ? undefined : initial.restart;
  const [state, setState] = useState<{ page: T | null; hidden: boolean; restart?: string; error?: unknown }>(
    { page: initial.ok ? initial : null, hidden: initial.ok, restart });
  const { lang, id } = params;
  useEffect(() => {
    if (!initial.ok) {
      if (restart) location.replace(restart);
      return;
    }
    // An empty page has no height, so the browser forgets the place of the reader. The page puts it back with the content.
    // Its own memory would only hold the top of that empty page, and it may come back to it after the content.
    history.scrollRestoration = "manual";
    let shown = false, top = keptPlace(), way: AbortSignal | undefined;
    return watchDisplay(signal => read(location.origin, new URL(location.href), { lang, id }, signal),
      (page, error) => {
        // Remove licensed content before the browser freezes a history entry.
        if (shown && !page) keepPlace(top = way && !way.aborted ? top! : scrollY);
        const proof = document.activeElement?.closest("a[data-field-proof]");
        const article = proof?.closest("article");
        const url = new URL(location.href);
        const expired = error instanceof CatalogError && error.status === 409 && url.searchParams.has("after");
        url.searchParams.delete("after");
        flushSync(() => setState({ page, hidden: !page && !error, restart: expired ? url.href : undefined, error: page ? undefined : error }));
        if (page && !shown && top) way = goTo(top);
        shown = !!page;
        // Only restore a lost proof focus inside the same surviving product.
        if (page && article?.isConnected && !proof?.isConnected && document.activeElement === document.body &&
            !document.hidden && !document.querySelector("dialog[open]")) {
          const heading = article.querySelector<HTMLElement>("h1,h2");
          (heading?.closest("a") ?? heading)?.focus({preventScroll:true});
        }
        if (expired) location.replace(url.href);
      });
  }, [initial.ok, restart, id, lang, read]);
  return state;
}
