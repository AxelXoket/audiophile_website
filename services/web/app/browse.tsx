import { data, useLoaderData } from "react-router";
import type { Route } from "./+types/browse";
import { catalog, CatalogError, parsePage } from "./catalog";

export async function loader({ request, params }: Route.LoaderArgs) {
  const url = new URL(request.url);
  try {
    const query = parsePage(params.lang, url.searchParams);
    const page = await catalog(process.env.BFF_ORIGIN ?? "").browse(query, request.signal);
    // Only transfer the fields used by the document to the browser.
    const items = page.data!.map(({ variant }) => ({ id: variant.id, brand: variant.brand, model: variant.model }));
    if (page.nextCursor) url.searchParams.set("after", page.nextCursor);
    return { ok: true as const, items, next: page.nextCursor ? url.pathname + url.search : null };
  } catch (error) {
    request.signal.throwIfAborted();
    const code = error instanceof CatalogError ? error.status : 503;
    return data({ ok: false as const }, { status: [400, 422].includes(code) ? 400 : code === 409 ? 409 : 503 });
  }
}

export default function Browse({ params }: Route.ComponentProps) {
  const page = useLoaderData<typeof loader>();
  const tr = params.lang === "tr";
  if (!page.ok) return <a href={"/" + params.lang}>{tr ? "Yeniden başla" : "Start over"}</a>;
  return <>
    <h1>{tr ? "Katalog" : "Catalog"}</h1>
    <ul>{page.items.map(item => <li key={item.id}>{item.brand} {item.model}</li>)}</ul>
    {page.next && <a href={page.next}>{tr ? "Sonraki" : "Next"}</a>}
  </>;
}
