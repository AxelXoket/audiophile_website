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
  const restart = initial.ok ? undefined : initial.restart;
  const [state, setState] = useState<{ page: T | null; hidden: boolean; restart?: string; error?: unknown }>(
    { page: initial.ok ? initial : null, hidden: initial.ok, restart });
  const { lang, id } = params;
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
        const url = new URL(location.href);
        const expired = error instanceof CatalogError && error.status === 409 && url.searchParams.has("after");
        url.searchParams.delete("after");
        flushSync(() => setState({ page, hidden: !page && !error, restart: expired ? url.href : undefined, error: page ? undefined : error }));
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
