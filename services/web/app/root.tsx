import { Links, Outlet, Scripts, useLoaderData } from "react-router";
import type { Route } from "./+types/root";

export function loader({ request }: Route.LoaderArgs) {
  return { nonce: request.headers.get("X-Document-Nonce") ?? "",
    lang: new URL(request.url).pathname.split("/")[1] === "tr" ? "tr" : "en" };
}

export default function Root() {
  const { nonce, lang } = useLoaderData<typeof loader>();
  return <html lang={lang}><head>
    <meta charSet="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>The Audiophile Catalog</title>
    <Links nonce={nonce} />
  </head><body><main><Outlet /></main><Scripts nonce={nonce} /></body></html>;
}
