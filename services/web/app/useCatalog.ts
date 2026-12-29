import { startTransition, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CatalogError } from "./catalog";
import type { Asked } from "./catalog";
import { hold, watchDisplay } from "./display";

type Route = { lang?: string; id?: string };

let known = false;
/** The entry of this page in the history of the tab. Back and a reload find the same one. A link opens a new one, also from the page itself. */
function visit(): string {
  const [opened] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (!history.state?.visit || !known && opened?.type === "navigate") history.replaceState({ ...history.state, visit: crypto.randomUUID() }, "");
  known = true;
  return history.state.visit;
}
/** What this tab kept of its last visits under a name, the newest one last. No address is kept. */
function visits<T>(name: string): [string, T][] {
  try { return JSON.parse(sessionStorage.getItem(name) ?? "[]"); } catch { return []; }
}
export const kept = <T,>(name: string) => visits<T>(name).find(([id]) => id === visit())?.[1];
export function keep<T>(name: string, value: T) {
  try { sessionStorage.setItem(name, JSON.stringify([...visits<T>(name).filter(([id]) => id !== visit()), [visit(), value]].slice(-50))); }
  catch { /* A restricted tab starts each page at its top, with its panels as they come. */ }
}
/** The panels that opened or closed on this page, by their names. They come back as they were with content that left for a while. */
let panels: Record<string, boolean> | undefined;
export const turned = () => panels ??= kept<Record<string, boolean>>("catalog.panels") ?? {};
export function turn(name: string, open: boolean) {
  if (turned()[name] !== open) keep("catalog.panels", Object.assign(turned(), { [name]: open }));
}
/** Ends with the first move of the reader. */
export function untilMoved() {
  const way = new AbortController();
  for (const move of ["wheel", "touchstart", "pointerdown", "keydown"]) addEventListener(move, () => way.abort(), { signal: way.signal, passive: true });
  return way;
}
/** Go to a place of the page. The comments come after the rest, so the page may still grow until the place is there. A move of the reader ends the wait. */
function goTo(top: number) {
  const way = untilMoved(), { signal } = way;
  const grown = new ResizeObserver(() => { scrollTo({ top, behavior: "instant" }); if (Math.abs(scrollY - top) <= 1) way.abort(); });
  signal.addEventListener("abort", () => grown.disconnect());
  setTimeout(() => way.abort(), 5000);
  scrollTo({ top, behavior: "instant" });
  grown.observe(document.body);
  return signal;
}

/** Milliseconds since this document was asked for, while its head shows what the server read for it. That read came later, so the count is never short. */
function spent() {
  const asked = document.documentElement.dataset.fresh;
  return asked === undefined ? undefined : Math.max(performance.now(), Date.now() - Number(asked));
}

export function useCatalog<T extends { ok: true; remaining: number; asked: Asked; snapshot: string; partial: boolean }>(
  initial: NoInfer<T> | { ok: false; restart?: string },
  params: Route,
  read: (origin: string, url: URL, params: Route, signal: AbortSignal) => Promise<T>
) {
  const restart = initial.ok ? undefined : initial.restart;
  const [state, setState] = useState<{ page: T | null; hidden: boolean; restart?: string; error?: unknown }>(
    { page: initial.ok ? initial : null, hidden: initial.ok, restart });
  const { lang, id } = params, watch = useRef<ReturnType<typeof watchDisplay<T>>>(null), place = useRef("");
  // The page shows its content itself from here on. The word of the head stays: without it every part of the page would get its style again.
  useLayoutEffect(() => {
    if (!state.hidden && spent() !== undefined) document.documentElement.dataset.opened = "";
  }, [state.hidden]);
  useEffect(() => {
    if (!initial.ok) {
      if (restart) location.replace(restart);
      return;
    }
    // An empty page has no height, so the browser forgets the place of the reader. The page puts it back with the content.
    // Its own memory would only hold the top of that empty page, and it may come back to it after the content.
    history.scrollRestoration = "manual";
    let shown = false, top = kept<number>("catalog.places"), way: AbortSignal | undefined;
    const since = spent(), site = document.querySelector<HTMLElement>("main > *");
    const stop = watch.current = watchDisplay(signal => read(location.origin, new URL(location.href), { lang, id }, signal),
      (page, error) => {
        // What came with the document stands on the screen already. The page takes it over beside its other work.
        if (page === initial) { shown = true; return startTransition(() => setState({ page, hidden: false })); }
        // Remove licensed content before the browser freezes a history entry.
        if (shown && !page) keep("catalog.places", top = way && !way.aborted ? top! : scrollY);
        if (!page) delete document.documentElement.dataset.fresh;
        const proof = document.activeElement?.closest("a[data-field-proof]");
        const article = proof?.closest("article");
        const url = new URL(location.href);
        const expired = error instanceof CatalogError && error.status === 409 && url.searchParams.has("after");
        url.searchParams.delete("after");
        // Content that is read again keeps its room, so the reader stays in place. Words in its place stand at the top.
        if (!page && !error && shown) hold(site,true);
        flushSync(() => setState({ page, hidden: !page && !error, restart: expired ? url.href : undefined, error: page ? undefined : error }));
        if (page || error) hold(site,false);
        // The top of a page is a place too, also when its address names a card or the list.
        if (page && !shown && top !== undefined) way = goTo(top);
        shown = !!page;
        // Only restore a lost proof focus inside the same surviving product.
        if (page && article?.isConnected && !proof?.isConnected && document.activeElement === document.body &&
            !document.hidden && !document.querySelector("dialog[open]")) {
          const heading = article.querySelector<HTMLElement>("h1,h2");
          (heading?.closest("a") ?? heading)?.focus({preventScroll:true});
        }
        if (expired) location.replace(url.href);
      }, since === undefined ? undefined : { page: initial, spent: since });
    // Back and Forward between two places of this page. The router does not hear of them. See root.tsx.
    place.current = location.search;
    const step = () => { if (location.search !== place.current) { place.current = location.search; stop.again(true); } };
    addEventListener("place", step);
    return () => { removeEventListener("place", step); stop(); };
  }, [initial.ok, restart, id, lang, read]);
  return { ...state,
    /** Goes to another place of this page, which stays: `known` is what is known of the new place already, and the catalog tells the rest. */
    go(href: string, known: T) {
      // The tags belong to the place before. Without them the catalog is read for this one.
      const page = { ...known, asked:[] };
      history.pushState({ ...history.state, visit: crypto.randomUUID() }, "", href);
      place.current = location.search;
      flushSync(() => setState({ page, hidden: false }));
      watch.current?.again(false, page);
    } };
}
