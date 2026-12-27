import type { ReactNode } from "react";
import { Links, Outlet, Scripts, useLoaderData, useLocation, useMatches, useRouteLoaderData } from "react-router";
import type { Route } from "./+types/root";
import { modelTitle, pageHead, pageTitle } from "./journey";
import { Broken } from "./lost";
import card from "./assets/mark/card/hero.webp";
import icon from "./assets/mark/icon/hero.webp";

export const links: Route.LinksFunction = () => [{ rel:"icon", type:"image/webp", href:icon }, { rel:"apple-touch-icon", href:icon }];

export function loader({ request }: Route.LoaderArgs) {
  const path = new URL(request.url).pathname;
  const tr = path === "/" ? request.headers.get("X-Document-Language") === "tr" : path.split("/")[1] === "tr";
  // The gateway says with each page when no new account can be made. The registration address then carries the sign-in form.
  const registration = request.headers.get("X-Document-Registration") !== "closed";
  // The public origin is the one the page reads its catalog from. Addresses for a search engine start with it.
  return { nonce: request.headers.get("X-Document-Nonce") ?? "", origin: process.env.BFF_ORIGIN ?? "", registration,
    lang: tr ? "tr" : "en", title: pageTitle(registration ? path : path.replace(/^(\/(?:tr|en))\/register$/, "$1/login")) };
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

/** What the page's own read answered, as far as the head needs it. A catalog has items, a product has one row. */
type Shown = { ok?: boolean; items?: unknown[]; rows?: { variant: { brand: string; model: string } }[] } | null | undefined;

// One shell for every page and for the page that stands in when one of them fails.
export function Layout({ children }: { children: ReactNode }) {
  const { nonce = "", lang = "en", title = pageTitle("/"), origin = "" } = useRouteLoaderData<typeof loader>("root") ?? {};
  const place = useLocation(), shown = useMatches().at(-1)?.loaderData as Shown;
  // A product page that answered carries the name of its model in its title, to a search engine and to a shared link.
  const model = shown?.ok && shown.rows?.length === 1 ? shown.rows[0].variant.brand + " " + shown.rows[0].variant.model : undefined;
  const name = model ? modelTitle(model) : title;
  // A read that failed and a catalog without a model leave nothing to list.
  const head = pageHead(place.pathname, place.search, lang === "tr", model, shown?.ok === false || shown?.items?.length === 0);
  const theme = typeof document === "undefined" ? undefined : document.documentElement.dataset.theme;
  return <html lang={lang} data-theme={theme}><head>
    <meta charSet="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{name}</title>
    <meta name="description" content={head.description} />
    <meta property="og:title" content={name} />
    <meta property="og:description" content={head.description} />
    {origin && <meta property="og:image" content={origin + card} />}
    <meta name="twitter:card" content="summary_large_image" />
    {!head.addresses ? <meta name="robots" content="noindex" /> : origin && <>
      <link rel="canonical" href={origin + head.addresses[lang === "tr" ? "tr" : "en"]} />
      <link rel="alternate" hrefLang="tr" href={origin + head.addresses.tr} />
      <link rel="alternate" hrefLang="en" href={origin + head.addresses.en} />
    </>}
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
