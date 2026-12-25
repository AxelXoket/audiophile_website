import type { ReactNode } from "react";
import { Links, Outlet, Scripts, useLoaderData, useRouteLoaderData } from "react-router";
import type { Route } from "./+types/root";
import { pageTitle } from "./journey";
import { Broken } from "./lost";

export function loader({ request }: Route.LoaderArgs) {
  const path = new URL(request.url).pathname;
  const tr = path === "/" ? request.headers.get("X-Document-Language") === "tr" : path.split("/")[1] === "tr";
  return { nonce: request.headers.get("X-Document-Nonce") ?? "",
    lang: tr ? "tr" : "en", title: pageTitle(path) };
}

// Use only fixed theme names before the first stylesheet and React hydration.
const restoreTheme = `try {
  const theme = localStorage.getItem("catalog.theme");
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch {}`;

// Opt in before any stylesheet arrives. Chromium cancels the transition when the first of several files lacks the rule.
const allowTransition = `try {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("@media (prefers-reduced-motion:no-preference){@view-transition{navigation:auto}}");
  document.adoptedStyleSheets.push(sheet);
} catch {}`;

// Back and Forward between two places of one page are the browser's own work. The router would ask the
// server for the page again, no address answers that, and the page would be lost. This listener is the
// first one on the window, so the router never hears such a step.
const keepPlace = `{
  const here = location.pathname;
  addEventListener("popstate", event => { if (location.pathname === here) event.stopImmediatePropagation(); }, true);
}`;

// One shell for every page and for the page that stands in when one of them fails.
export function Layout({ children }: { children: ReactNode }) {
  const { nonce = "", lang = "en", title = pageTitle("/") } = useRouteLoaderData<typeof loader>("root") ?? {};
  const theme = typeof document === "undefined" ? undefined : document.documentElement.dataset.theme;
  return <html lang={lang} data-theme={theme}><head>
    <meta charSet="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{title}</title>
    <script nonce={nonce}>{restoreTheme + allowTransition + keepPlace}</script>
    <Links nonce={nonce} />
  </head><body><main>{children}</main><Scripts nonce={nonce} /></body></html>;
}

export default function Root() {
  return <Outlet context={useLoaderData<typeof loader>().lang} />;
}

// A page that failed to draw leaves a way to try again and a way home.
export function ErrorBoundary() {
  const tr = useRouteLoaderData<typeof loader>("root")?.lang === "tr";
  return <Broken tr={tr}/>;
}
