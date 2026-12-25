import { Links, Outlet, Scripts, useLoaderData } from "react-router";
import type { Route } from "./+types/root";

export function loader({ request }: Route.LoaderArgs) {
  const path = new URL(request.url).pathname;
  const tr = path === "/" ? request.headers.get("X-Document-Language") === "tr" : path.split("/")[1] === "tr";
  return { nonce: request.headers.get("X-Document-Nonce") ?? "",
    lang: tr ? "tr" : "en" };
}

// Use only fixed theme names before the first stylesheet and React hydration.
const restoreTheme = `try {
  const theme = localStorage.getItem("catalog.theme");
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch {}`;

export default function Root() {
  const { nonce, lang } = useLoaderData<typeof loader>();
  const theme = typeof document === "undefined" ? undefined : document.documentElement.dataset.theme;
  return <html lang={lang} data-theme={theme}><head>
    <meta charSet="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>The Audiophile Catalog</title>
    <script nonce={nonce}>{restoreTheme}</script>
    <Links nonce={nonce} />
  </head><body><main><Outlet context={lang} /></main><Scripts nonce={nonce} /></body></html>;
}
