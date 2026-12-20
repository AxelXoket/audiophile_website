import { ModelSources, Photograph } from "./Photograph";
import { useEffect, useState } from "react";
import { capacity, distinguishTab, selection } from "./selection";
import { data, useLoaderData } from "react-router";
import type { Route } from "./+types/browse";
import { useCatalog } from "./useCatalog";
import { catalog, CatalogError, displayTime, parsePage, publicQuery } from "./catalog";

async function readBrowse(origin: string, url: URL, params: { lang?: string }, signal: AbortSignal) {
  const query = parsePage(params.lang ?? "", url.searchParams);
  const reader = catalog(origin);
  const [page, filters] = await Promise.all([reader.browse(query, signal), reader.filters(query, signal)]);
  const remaining = displayTime(page, filters);
  // Only transfer the fields used by the document to the browser.
  const items = page.data!.map(({ variant, identitySources, photo, lowestOffer, lowestTotal }) =>
    ({ id: variant.id, brand: variant.brand, model: variant.model, identitySources,
      photo, lowestOffer, lowestTotal }));
  const { market, shipTo, currency } = query;
  const destination = { market, shipTo, currency };
  return { ok: true as const, items, remaining, destination, facets: filters.data!,
    selection: { ...query, after: undefined },
    next: page.nextCursor ? url.pathname + "?" + publicQuery({ ...query, after: page.nextCursor }) : null };
}

export async function loader({ request, params }: Route.LoaderArgs) {
  try {
    return await readBrowse(process.env.BFF_ORIGIN ?? "", new URL(request.url), params, request.signal);
  } catch (error) {
    request.signal.throwIfAborted();
    const code = error instanceof CatalogError ? error.status : 503;
    const url = new URL(request.url);
    const reset = code === 409 && url.searchParams.has("after");
    url.searchParams.delete("after");
    const restart = reset ? url.pathname + url.search : undefined;
    return data({ ok: false as const, restart }, { status: [400, 422].includes(code) ? 400 : code === 409 ? 409 : 503 });
  }
}

export default function Browse({ params }: Route.ComponentProps) {
  const { page, hidden } = useCatalog(useLoaderData<typeof loader>(), params, readBrowse);
  const tr = params.lang === "tr";
  const [chosen, setChosen] = useState<string[]>([]);
  const [replacement, setReplacement] = useState("");
  useEffect(() => {
    let channel: BroadcastChannel | undefined;
    try {
      setChosen(selection(sessionStorage).read());
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel("catalog-tabs");
        distinguishTab(sessionStorage, channel);
      }
    } catch { /* A restricted tab keeps its selection in memory. */ }
    return () => channel?.close();
  }, []);
  function choose(ids: string[]) {
    try { selection(sessionStorage).save(ids); } catch { /* Storage disabled. */ }
    setChosen(ids);
    setReplacement("");
  }
  if (!page && hidden) return null;
  if (!page) return <a href={"/" + params.lang}>{tr ? "Yeniden başla" : "Start over"}</a>;
  return <div hidden={hidden}>
    <a href={(tr ? "/en" : "/tr") + "/catalog?" + publicQuery(page.selection)} lang={tr ? "en" : "tr"}>
      {tr ? "English" : "Türkçe"}
    </a>
    <h1>{tr ? "Katalog" : "Catalog"}</h1>
    <form method="get" onSubmit={event => {
      event.preventDefault();
      const params = new URLSearchParams();
      for (const [name, value] of new FormData(event.currentTarget)) {
        const parts = ["brand","form","driver","enclosure"].includes(name) ? String(value).split(",") : [String(value)];
        for (const part of parts) if (part.trim()) params.append(name, part.trim());
      }
      params.sort();
      window.location.search = params.toString();
    }}>
      {Object.entries(page.destination).map(([name, value]) =>
        <input key={name} type="hidden" name={name} value={value} />)}
      <label>Search <input name="q" defaultValue={page.selection.q} /></label>
      <datalist id="brands">{page.facets.brands.map(value => <option key={value}>{value}</option>)}</datalist>
      <datalist id="forms">{page.facets.forms.map(value => <option key={value}>{value}</option>)}</datalist>
      {(["brand","form","driver","enclosure"] as const).map(name =>
        <label key={name}>{name} <input name={name} list={name + "s"} defaultValue={page.selection[name]?.join(",")} /></label>)}
      <label>Maximum weight <input name="maxWeight" type="number" step="any" defaultValue={page.selection.maxWeight} /></label>
      <label>Maximum price <input name="maxTotal" type="number" step="any" defaultValue={page.selection.maxTotal} /></label>
      <label>In stock <input name="inStock" type="checkbox" value="true" defaultChecked={page.selection.inStock} /></label>
      <label>Sort <select name="sort" defaultValue={page.selection.sort}><option>name</option><option>price-asc</option></select></label>
      <button>Apply filters</button>
    </form>
    <form method="get" action={"/" + params.lang + "/compare"} onSubmit={event => {
      if (chosen.length < 2 || replacement) event.preventDefault();
    }}>
      {Object.entries(page.destination).map(([name, value]) =>
        <input key={name} type="hidden" name={name} value={value} />)}
      <ul>{page.items.map(item => <li key={item.id}>
        <a href={"/" + params.lang + "/products/" + encodeURIComponent(item.id) + "?" +
          publicQuery({ ...page.destination, lang: page.selection.lang })}>{item.brand} {item.model}</a>
        <ModelSources sources={item.identitySources} />
        {item.photo && !hidden && <Photograph photo={item.photo} model={item.model} compare />}
        {item.lowestOffer && <p>{item.lowestTotal} {item.lowestOffer.currency} ({item.lowestOffer.condition})<br />
          Source {item.lowestOffer.url ? <a href={item.lowestOffer.url} rel="noreferrer">{item.lowestOffer.source}</a>
            : item.lowestOffer.source} {item.lowestOffer.observedAt}</p>}
        <label><input type="checkbox" checked={chosen.includes(item.id)} onChange={event => {
          if (!event.currentTarget.checked) choose(chosen.filter(id => id !== item.id));
          else if (chosen.length === capacity) setReplacement(item.id);
          else choose([...chosen, item.id]);
        }} /> Compare {item.model}</label>
      </li>)}</ul>
      {chosen.map((id, index) => <div key={id}>
        <input type="hidden" name="id" value={id} />
        {id}
        <button type="button" onClick={() => choose(chosen.filter(other => other !== id))}>Remove {id}</button>
        {index > 0 && <button type="button" onClick={() =>
          choose([id, ...chosen.filter(other => other !== id)])}>Use {id} as reference</button>}
        {replacement && <button type="button" onClick={() => choose(chosen.with(index, replacement))}>
          Replace {id} with {replacement}</button>}
      </div>)}
      {replacement && <button type="button" onClick={() => setReplacement("")}>Keep current selection</button>}
      <button disabled={chosen.length < 2 || !!replacement}>Compare products</button>
    </form>
    {page.next && <a href={page.next}>{tr ? "Sonraki" : "Next"}</a>}
  </div>;
}
