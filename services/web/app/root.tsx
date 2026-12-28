import type { ReactNode } from "react";
import { Links, Outlet, Scripts, useLoaderData, useLocation, useMatches, useRouteLoaderData } from "react-router";
import type { Route } from "./+types/root";
import { modelTitle, pageHead, pageTitle } from "./journey";
import { Broken } from "./lost";
import card from "./assets/mark/card/hero.webp";
import icon from "./assets/mark/icon/hero.webp";
import plex from "./assets/plex.ttf";
import space from "./assets/space.ttf";

// Every page is set in these two. A letter that arrives after the first frame moves the menu.
const letters = [space, plex].map(href => ({ rel:"preload", as:"font", type:"font/ttf", href, crossOrigin:"anonymous" as const }));
export const links: Route.LinksFunction = () => [...letters, { rel:"icon", type:"image/webp", href:icon }, { rel:"apple-touch-icon", href:icon }];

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
} catch {}
// Only the page that leaves becomes a picture, and it fades over the next one. A picture of the next page would be drawn anew in every frame.
addEventListener("pageswap", () => { document.documentElement.style.viewTransitionName = "root"; });
addEventListener("pagereveal", () => { document.documentElement.style.viewTransitionName = ""; });
`;

// The browser moves the mark of the menu by its place and its width, and a changing width is drawn by the page, which is busy
// starting. The same way as a transform alone runs beside the page. A slide that began with the press on the last page goes on with its
// own start and by its own clock, so the change of the page does not show in it.
const smoothMark = `addEventListener("pagereveal", event => {
  let last = {};
  try { last = JSON.parse(sessionStorage.getItem("mark")) ?? last; sessionStorage.removeItem("mark"); } catch {}
  event.viewTransition?.ready.then(() => {
    const motion = document.getAnimations().find(item => item.effect.pseudoElement === "::view-transition-group(nav-mark)"), way = motion?.effect;
    if (!way) return;
    const [from, to] = way.getKeyframes();
    way.setKeyframes([{ offset:0, easing:from.easing, transform:last.from ? to.transform + last.from : from.transform + " scaleX(" + parseFloat(from.width)/parseFloat(to.width) + ")" }]);
    // The clock of the wall is read on both pages, as it may be set while a page is open. A start that is still to come would hold the mark back.
    if (last.from) motion.startTime = Math.min(last.start - Date.now() + performance.now(), performance.now());
    if (last.shape) document.querySelector("header [aria-current] b")?.animate([{ offset:0, clipPath:last.shape }], { pseudoElement:"::before", duration:300, easing:"ease-out" });
  }).catch(() => {});
});
`;

// Back and Forward between two places of one page are the browser's own work. The router would ask the
// server for the page again, no address answers that, and the page would be lost. This listener is the
// first one on the window, so the router never hears such a step. A page that shows more than one place hears of it as "place".
const keepPlace = `{
  const here = location.pathname;
  addEventListener("popstate", event => {
    if (location.pathname !== here) return;
    event.stopImmediatePropagation();
    dispatchEvent(new Event("place"));
  }, true);
}`;

// A page opened by a link shows what the server has just read, from its first frame on. Every other way to a page waits for a read of
// its own: Back, a reload and a browser without scripts. The document knows the cards alone, so a reader
// who chose the list waits as well. If the page has not taken over by the time of its next read, the content is hidden again.
const showFresh = (left: number) => `{
  const page = document.documentElement, hide = () => {
    if (page.dataset.fresh === undefined || page.dataset.opened !== undefined) return;
    // The reader may come back to this place, and a page without its content has no height that could tell it. See useCatalog.ts.
    try {
      sessionStorage.setItem("catalog.places", JSON.stringify([...JSON.parse(sessionStorage.getItem("catalog.places") ?? "[]"), [visit, scrollY]].slice(-50)));
    } catch {}
    delete page.dataset.fresh;
  };
  const rest = ${Math.min(left, 15000)} - performance.now();
  const visit = crypto.randomUUID();
  let list = false;
  try { list = location.pathname.endsWith("/catalog") && sessionStorage.getItem("catalog.layout") === "list"; } catch {}
  if (rest > 0 && !list && performance.getEntriesByType("navigation")[0]?.type === "navigate") {
    page.dataset.fresh = Date.now() - performance.now();
    history.replaceState({ ...history.state, visit }, "");
    setTimeout(hide, rest);
    addEventListener("pagehide", hide);
  }
}`;

/** What the page's own read answered, as far as the head needs it. A catalog has items, a product has one row. */
type Shown = { ok?: boolean; remaining?: number; items?: unknown[]; rows?: { variant: { brand: string; model: string } }[] } | null | undefined;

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
    <script nonce={nonce}>{restoreTheme + allowTransition + smoothMark + keepPlace + (shown?.ok && shown.remaining ? showFresh(shown.remaining) : "")}</script>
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
