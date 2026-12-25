import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { CatalogError } from "./catalog";
import { watchDisplay } from "./display";

type Route = { lang?: string; id?: string };
export function useCatalog<T extends { ok: true; remaining: number }>(
  initial: NoInfer<T> | { ok: false; restart?: string },
  params: Route,
  read: (origin: string, url: URL, params: Route, signal: AbortSignal) => Promise<T>
) {
  const [state, setState] = useState<{ page: T | null; hidden: boolean }>(
    { page: initial.ok ? initial : null, hidden: initial.ok });
  const { lang, id } = params;
  const restart = initial.ok ? undefined : initial.restart;
  useEffect(() => {
    if (!initial.ok) {
      if (restart) location.replace(restart);
      return;
    }
    return watchDisplay(signal => read(location.origin, new URL(location.href), { lang, id }, signal),
      (page, error) => {
        // Remove licensed content before the browser freezes a history entry.
        const proof = document.activeElement?.closest("a[data-field-proof]");
        const article = proof?.closest("article");
        flushSync(() => setState({ page, hidden: !page && !error }));
        // Only restore a lost proof focus inside the same surviving product.
        if (page && article?.isConnected && !proof?.isConnected && document.activeElement === document.body &&
            !document.hidden && !document.querySelector("dialog[open]")) {
          const heading = article.querySelector<HTMLElement>("h1,h2");
          (heading?.closest("a") ?? heading)?.focus({preventScroll:true});
        }
        if (error instanceof CatalogError && error.status === 409) {
          const url = new URL(location.href);
          if (url.searchParams.has("after")) {
            url.searchParams.delete("after");
            location.replace(url.href);
          }
        }
      });
  }, [initial.ok, restart, id, lang, read]);
  return state;
}
