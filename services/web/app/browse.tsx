import { Pending, retryName } from "./Pending";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { data, redirect, useLoaderData, useLocation } from "react-router";
import type { Route } from "./+types/browse";
import { useCatalog } from "./useCatalog";
import { homeAddress, homeMarket, keepList } from "./journey";
import { distinguishTab } from "./selection";
import { catalog, CatalogError, displayTime, optionalSection, parsePage, publicQuery, readOrigin, type Page } from "./catalog";
import { browseUrl, cardAnchor, detailUrl, facts, label, options, placeName, type Field } from "./catalogDesign";
import { isConnection } from "./connections.ts";
import { useDrafts } from "./Comments";
import { CardInside, Compare, Connections, LibraryAlert, ListPrice, Lowest, Masthead, Modal, oneMore, pickLabel, pickName, QuickView, Save, useChosen, useLibrary } from "./CatalogViews";
import { Icon } from "./Icons";
import { ModelSources, NoPhoto, Photograph } from "./Photograph";
import { SelectedModel } from "./Reading";
import s from "./atelier.module.css";
import m from "./motion.module.css";

/** The models on one page: full rows in four, three and two columns. */
const shown = 36;
/** The connections of a model open on its card once each of them has a second source, so the row never tells only a part of them. */
const checked = (fields: Field[] = []) => fields.every(({ proofs }) => proofs.length > 1) ? fields : [];

/** An address that the catalog refuses as written. Asking again would get the same answer. */
const refused = (status: number) => status === 400 || status === 422;

async function readBrowse(origin: string, url: URL, params: { lang?: string }, signal: AbortSignal) {
  const query = parsePage(params.lang ?? "", url.searchParams);
  const reader = catalog(origin);
  const [page, filters] = await Promise.all([
    reader.browse({ ...query, limit: query.limit ?? shown }, signal),
    optionalSection(reader.filters(query, signal))
  ]);
  signal.throwIfAborted();
  const remaining = displayTime(page, filters);
  const items = page.data!.map(({ variant, formLabel, identitySources, photo, lowestOffer, lowestTotal, listPrice, fields }) =>
    ({ variant, formLabel, identitySources, photo, lowestOffer, lowestTotal, listPrice,
      // Without a price the card tells these lines. The page behind them stands in the story of the card and on the product page.
      facts: facts(fields,query.lang === "tr",variant.form),
      fields: checked(fields?.filter(f => isConnection(f.value.kind))) }));
  const { market, shipTo, currency } = query;
  return { ok: true as const, items, remaining, destination: { market, shipTo, currency }, facets: filters?.data ?? null,
    versions: { rightsVersion: page.rightsVersion, publicationVersion: page.publicationVersion },
    selection: { ...query, after: undefined }, paged: query.after !== undefined || query.page !== undefined, synthetic: page.synthetic, total: page.total,
    // Without a count the cursor tells whether one more page follows. A page behind a cursor has no number and leads on by the next cursor.
    last: query.after !== undefined ? 0 : page.total != null ? Math.ceil(page.total / (query.limit ?? shown)) : (query.page ?? 1) + (page.nextCursor ? 1 : 0),
    next: query.after !== undefined && page.nextCursor ? url.pathname + "?" + publicQuery({ ...query, after: page.nextCursor }) : null };
}

/** The way through the pages: the one before, the numbers around this one, and the one after. Each opens at the first of its models. */
function Pages({ query, last, next }: { query: Page; last: number; next: string | null }) {
  const tr = query.lang === "tr", now = query.page ?? 1, before = tr ? "Önceki" : "Previous", after = tr ? "Sonraki" : "Next";
  const step = (href: string | null, back: boolean) => <a className={m.nextLink} data-step={back ? "back" : "on"} {...href ? { href } : { role:"link", "aria-disabled":true }}>
    {back && <Icon name="back"/>}{back ? before : after}{!back && <Icon name="arrow"/>}</a>;
  return <nav className={s.pages} aria-label={tr ? "Sayfalar" : "Pages"}>{next ? step(next,false) : <>
    {step(now > 1 ? leaf(query,now-1) : null,true)}
    {[now-1,now,now+1].filter(page => page > 0 && page <= last).map(page => page === now ? <span key={page} aria-current="page">{page}</span> :
      <a key={page} href={leaf(query,page)} aria-label={(tr ? "Sayfa " : "Page ") + page}>{page}</a>)}
    {step(now < last ? leaf(query,now+1) : null,false)}
  </>}</nav>;
}
/** A page of the list by its number, from the first of its models on. */
const leaf = (query: Page, page: number) => browseUrl(query,{ page:page > 1 ? page : undefined }) + "#list";

// The filter answer names only the brands and the fits. For each other group one question asks for a single model with the fact.
const asks = { inStock:{ inStock:true, sort:"price-asc" }, driver:{ driver:Object.keys(options.driver) },
  enclosure:{ enclosure:Object.keys(options.enclosure) }, maxWeight:{ maxWeight:1e6 } } satisfies Record<string, Partial<Page>>;
/** What each market can answer, asked again after ten minutes. */
const known = new Map<string, { groups: string[]; until: number }>();
let asking = false;

/** One question after the other, for one market at a time. All visitors together never hold more than one connection with this. */
async function learn(place: string, page: Page) {
  asking = true;
  const groups: string[] = [];
  for (const [group, ask] of Object.entries(asks)) try {
    const [row] = (await catalog(readOrigin()).browse({ ...page, ...ask, limit:1 }, new AbortController().signal)).data!;
    // The cheapest model in stock also tells whether there is a delivered price at all.
    if (row) groups.push(group, ...row.lowestTotal == null ? [] : ["maxTotal"]);
  } catch { /* The group stays out until the next round. */ }
  // An address may name any market, so the oldest one leaves.
  if (known.size > 99) known.delete(known.keys().next().value!);
  known.set(place, { groups, until: Date.now() + 600_000 });
  asking = false;
}

/** The groups that some model of the market can answer, as far as the renderer knows. No page waits for more: the questions run behind it, for the next one. */
function answerable({ lang, market, shipTo, currency }: Page) {
  const place = [market, shipTo, currency].join(), kept = known.get(place);
  if (!asking && !(kept && Date.now() < kept.until)) void learn(place, { lang, market, shipTo, currency });
  return kept?.groups ?? [];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  // An address that names no market opens in the home market.
  const placed = homeAddress(new URL(request.url));
  if (placed) throw redirect(placed);
  try {
    const page = await readBrowse(readOrigin(), new URL(request.url), params, request.signal);
    return { ...page, offered: answerable(page.selection) };
  } catch (error) {
    request.signal.throwIfAborted();
    const code = error instanceof CatalogError ? error.status : 503;
    const url = new URL(request.url);
    const reset = code === 409 && url.searchParams.has("after");
    url.searchParams.delete("after");
    const restart = reset ? url.pathname + url.search : undefined;
    return data({ ok: false as const, restart, invalid: refused(code) }, { status: refused(code) ? 400 : code === 409 ? 409 : 503 });
  }
}

/** A group that no model can answer is left out. A choice that the address already carries stays, so it can be taken back. */
function Filters({ query, brands, forms, offered, close }: {query: Page; brands: string[]; forms: string[]; offered: string[]; close: () => void}) {
  const tr = query.lang === "tr";
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const { market, shipTo, currency, lang, sort, q, limit } = query;
    const params = new URLSearchParams(publicQuery({ market, shipTo, currency, lang, sort, q, limit }));
    for (const [key, value] of values) if (String(value).trim()) params.append(key, String(value).trim());
    location.assign(browseUrl(parsePage(lang, params), {}));
  }
  return <Modal title={tr ? "Filtreler" : "Filters"} tr={tr} close={close}>
    <form className={s.panel} onSubmit={apply}>
      <h2>{tr ? "Filtreler" : "Filters"}</h2>
      {(offered.includes("inStock") || query.inStock) && <label><input name="inStock" type="checkbox" value="true" defaultChecked={query.inStock}/>{tr ? "Yalnız stoktakiler" : "In stock"}</label>}
      {(["brand","form","driver","enclosure"] as const).map((key,i) => {
        const entries = key === "brand" ? brands : key === "form" ? forms : offered.includes(key) ? Object.keys(options[key]) : [];
        const values = new Map([...(query[key] ?? []), ...entries].map(v => [v.toLowerCase(),v]));
        return !values.size ? null : <fieldset key={key}>
          <legend>{(tr ? ["Marka","Yerleşim","Sürücü","Kabin"] : ["Brand","Fit","Driver","Enclosure"])[i]}</legend>
          <div className={s.options}>{[...values].map(([value,text]) =>
            <label key={value}><input type="checkbox" name={key} value={value}
              defaultChecked={query[key]?.includes(value)}/>{key === "brand" ? text : label(key,value,tr)}</label>)}</div>
        </fieldset>;
      })}
      {(offered.includes("maxWeight") || query.maxWeight !== undefined) && <label>{tr ? "En fazla ağırlık (g)" : "Maximum weight (g)"}<input name="maxWeight" type="number" step="any" min="0" defaultValue={query.maxWeight}/></label>}
      {(offered.includes("maxTotal") || query.maxTotal !== undefined) && <label>{tr ? "En yüksek toplam" : "Maximum total"} ({query.currency})<input name="maxTotal" type="number" step="any" min="0" defaultValue={query.maxTotal}/></label>}
      <button className={s.primary}>{tr ? "Uygula" : "Apply filters"}<Icon name="arrow"/></button>
    </form>
  </Modal>;
}

export default function Browse({ params }: Route.ComponentProps) {
  const loaded = useLoaderData<typeof loader>(), place = useLocation();
  const { page, hidden, restart, error } = useCatalog(loaded, params, readBrowse);
  const tr = params.lang === "tr";
  const { ids: chosen, keep, toggle: flip } = useChosen();
  const [replacement, setReplacement] = useState("");
  const [tray, showTray] = useState(false);
  const [list, setList] = useState(false);
  const [filters, setFilters] = useState(false);
  const [current, view] = useState("");
  const [opened, open] = useState<string[]>([]);
  // How far each open card was read. A page that hides takes its cards away and brings them back.
  const depths = useRef(new Map<string, number>());
  const drafts = useDrafts();
  const grid = useRef<HTMLUListElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const library = useLibrary();
  // A page that the browser brings back whole may meet another choice. A replacement asked for before it left no longer fits.
  useEffect(() => setReplacement(""), [chosen]);
  useEffect(() => {
    let channel: BroadcastChannel | undefined;
    try {
      setList(sessionStorage.getItem("catalog.layout") === "list");
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel("catalog-tabs");
        distinguishTab(sessionStorage, channel);
      }
    } catch { /* A restricted tab keeps its selection in memory. */ }
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey &&
        !document.querySelector("dialog[open]") && !(event.target instanceof Element && event.target.closest("input,textarea,select"))) {
        event.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", focusSearch);
    return () => { channel?.close(); window.removeEventListener("keydown",focusSearch); };
  }, []);
  useEffect(() => {
    if (page) keepList(location.pathname + location.search,page.items.map(row => row.variant.id));
  }, [page]);
  // A list that waited for a read was hidden, so the browser could not go to its models or to a linked card itself.
  const landed = useRef(false);
  useEffect(() => {
    if (hidden || !page || landed.current) return;
    landed.current = true;
    if (location.hash === "#list" && document.documentElement.dataset.opened === undefined) grid.current!.scrollIntoView();
    const card = location.hash.startsWith("#card-") && document.getElementById(location.hash.slice(1));
    if (!card) return;
    if (document.documentElement.dataset.opened === undefined) card.scrollIntoView({ block:"start" });
    // The place of the link itself takes the keyboard. The browser goes there once more when the page has loaded, and a part of the card
    // would lose the keyboard then. Its first link would also wear the frame of a keyboard that nobody has used.
    card.tabIndex = -1;
    // A reader who already writes in the search stays there.
    if (document.activeElement === document.body) card.focus({ preventScroll:true });
  }, [hidden,page]);
  // A page that glides past under a resting pointer must not get stuck in a card. Only a moved pointer lets the wheel in.
  useEffect(() => {
    const place = grid.current;
    if (!place) return;
    const moved = () => { place.dataset.pointer = "moved"; }, glide = () => { delete place.dataset.pointer; };
    place.addEventListener("pointermove",moved);
    window.addEventListener("scroll",glide,{passive:true});
    return () => { place.removeEventListener("pointermove",moved); window.removeEventListener("scroll",glide); };
  }, [!page]);
  const unfold = (id: string) => open(now => now.includes(id) ? now : [...now,id]);
  // A reader inside the card returns to its button. A pointer that only scrolled back leaves the focus alone.
  function fold(id: string) {
    const card = document.getElementById(cardAnchor(id))!, box = document.getElementById("story-" + id)!, now = document.activeElement;
    if (card.contains(now) && now !== card) card.querySelector<HTMLElement>("[aria-controls]")?.focus({ preventScroll:true });
    // The story leaves once the front is back, so the way there can be seen.
    if (box.scrollTop && !matchMedia("(prefers-reduced-motion: reduce)").matches) box.scrollTo({ top:0, behavior:"smooth" });
    else flushSync(() => open(now => now.filter(one => one !== id)));
  }
  // The way back up ends at the models. The keyboard goes along, and its next stop is the first of them.
  function rise() {
    const first = grid.current!.firstElementChild as HTMLElement | null;
    if (first) { first.tabIndex = -1; first.focus({ preventScroll:true }); }
    grid.current!.scrollIntoView({ behavior:matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  function choose(ids: string[]) {
    keep(ids);
    setReplacement("");
  }
  // A sixth model finds no room. The tray then asks which model it replaces.
  function toggle(id: string) {
    if (flip(id)) setReplacement("");
    else { view(""); setReplacement(id); }
  }
  const member = library.signedIn;
  if (!page) {
    const here = place.pathname + place.search;
    // The way out of a refused filter keeps the market, the delivery and the currency. Where nothing else stands in
    // the address, one of those three is the refused part, and the catalog of this language opens.
    const kept = new URLSearchParams([...new URLSearchParams(place.search)].filter(([name]) => ["market","shipTo","currency"].includes(name)));
    const bare = place.pathname + "?" + kept, clear = [...kept].length === 3 && bare !== here ? bare : browseUrl(homeMarket(tr ? "tr" : "en"),{});
    // An old page link restarts at the first page. That is not a failure. A refused filter is not an outage either.
    const [said, href, name] = restart ? [tr ? "Liste yenilendi. İlk sayfa açılıyor." : "The list has changed. Opening the first page.", restart, tr ? "İlk sayfayı aç" : "Open the first page"] :
      (loaded.ok ? error instanceof CatalogError && refused(error.status) : loaded.invalid) ?
        [tr ? "Bu filtre geçersiz." : "This filter is not valid.", clear, tr ? "Filtreleri temizle" : "Clear filters"] :
        [tr ? "Katalog alınamadı." : "Catalog unavailable.", here, retryName(tr)];
    return <div className={s.site}><Masthead tr={tr} place="catalog" member={member} other={browseUrl(homeMarket(tr ? "en" : "tr"),{})}/>
      {hidden ? <Pending tr={tr}/> : <div className={s.empty}>
        <h1>{tr ? "Katalog" : "Catalog"}</h1>
        <p role={restart ? "status" : "alert"}>{said}</p>
        <a href={href}>{name}</a>
      </div>}</div>;
  }
  const { items, selection: query, destination } = page;
  // A page where no model has a price says so once, above the list. Its cards then carry no price line.
  const delivered = (item: typeof items[number]) => item.lowestOffer && item.lowestTotal != null, priced = items.some(delivered);
  // The page may read a first price after its document was made.
  const offered = [...loaded.ok ? loaded.offered : [], ...priced ? ["inStock", "maxTotal"] : []];
  const base = { ...destination, lang: query.lang };
  // A chosen model on this page has its name at hand. One from another page is read by its code.
  const names = new Map(items.map(row => [row.variant.id, row.variant.brand + " " + row.variant.model]));
  const clean = browseUrl(base,{});
  const index = items.findIndex(row => row.variant.id === current);
  const change = (step: number) => view(items[(index + step + items.length) % items.length].variant.id);
  const selected = ["brand","driver","enclosure","form","maxWeight","maxTotal","inStock","q"] as const;
  const active = selected.filter(key => query[key] !== undefined);
  const first = browseUrl(query,{});
  const allFits = browseUrl(query,{form:undefined});
  const fits = [["over-ear"], ["on-ear"], ["in-ear","wireless-in-ear"]].map(form => ({
    href:browseUrl(query,{form}), name:label("form",form[0],tr),
    current:query.form?.every(value => form.includes(value))
  }));
  const singleReset = active.length === 1 && browseUrl(query,{ [active[0]]:undefined }) === clean;
  // The list may have become shorter than the number in the address.
  const now = query.page ?? 1, gone = !items.length && now > 1 && page.last > 0, more = page.paged || page.last > 1;
  const emptyReset = !gone && !items.length && first !== clean;
  const showReset = items.length > 0 && first !== clean && !singleReset;
  const chips = active.filter(key => {
    if (key === "q" && emptyReset && singleReset) return false;
    return key !== "form" || !fits.some(fit => fit.href === first);
  });
  const save = (id: string, name: string) => <Save library={library} id={id} name={name} page={query} tr={tr}/>;
  return <div className={s.site}>
    <Masthead tr={tr} place="catalog" page={base} other={browseUrl(query,{lang:tr ? "en" : "tr", page:query.page})} member={member}/>
    {hidden && <Pending tr={tr}/>}
    <div className={s.rise} hidden={hidden}>
    <div className={s.banner}><div className={s.wrap}>
      <div className={s.intro}>
        <h1>{tr ? "Kulaklıklar" : "Headphones"}</h1>
        <form className={s.search} role="search" onSubmit={event => {
          event.preventDefault();
          location.assign(browseUrl(query, { q: input.current?.value.trim() || undefined }));
        }}>
          <button type="submit" aria-label={tr ? "Ara" : "Search"}><Icon name="search"/></button>
          <input ref={input} name="q" maxLength={100} type="search" defaultValue={query.q}
            aria-label={tr ? "Model veya marka ara" : "Search model or brand"}
            placeholder={tr ? "Model veya marka ara" : "Search model or brand"}/>
          <kbd aria-hidden="true">/</kbd>
          {[...new URLSearchParams(publicQuery({ ...query, q:undefined, page:undefined }))].map(([name,value]) => <input key={name + value} type="hidden" name={name} value={value}/>)}
        </form>
      </div>
    </div></div>
    <div className={filters || index >= 0 || hidden ? s.wrap : s.wrap + " " + m.ready}>
      <div className={s.bar}>
        <button className={s.filters} disabled={!page.facets} onClick={() => setFilters(true)}><Icon name="filter" size={18}/>{tr ? "Filtreler" : "Filters"}</button>
        <div className={s.group}>
          {!query.form ? <span aria-current="true">{tr ? "Tümü" : "All"}</span> :
            (!emptyReset || allFits !== clean) && <a href={allFits}>{tr ? "Tümü" : "All"}</a>}
          {fits.map(({href,name,current}) => href === first ?
            <span key={href} aria-current="true">{name}</span> :
            <a key={href} href={href} aria-current={current ? "true" : undefined}>{name}</a>)}
        </div>
        <span className={s.result}>{page.total ?? items.length + (more ? "+" : "")} {tr || (page.total ?? (more ? 0 : items.length)) === 1 ? "model" : "models"}</span>
        {/* Without a delivered price both orders are the same, and there is nothing to choose. */}
        {(offered.includes("maxTotal") || query.sort === "price-asc") && <label className={s.sort}><span>{query.sort === "price-asc" ? tr ? "Artan fiyat" : "Lowest price" : "Model A-Z"}</span>
          <Icon name="down" size={14}/><select aria-label={tr ? "Sırala" : "Sort"} value={query.sort ?? "name"}
            onChange={event => location.assign(browseUrl(query,{ sort:event.target.value as Page["sort"] }))}>
            <option value="name">Model A-Z</option>
            <option value="price-asc">{tr ? "Artan fiyat" : "Lowest price"}</option>
          </select>
        </label>}
        <div className={s.view}>{[false,true].map(value =>
          <button key={String(value)} aria-label={value ? tr ? "Liste" : "List" : tr ? "Izgara" : "Grid"}
            aria-pressed={list === value} onClick={() => {
              if (value === list) return;
              // Each card goes back to its front while it can still scroll. In a list it cannot, and the browser would bring its old place back.
              flushSync(() => open([]));
              setList(value);
              try { sessionStorage.setItem("catalog.layout",value ? "list" : "grid"); } catch { /* Memory only. */ }
            }}><Icon name={value ? "list" : "grid"} size={17} fill={!value}/></button>)}</div>
      </div>
      {(chips.length > 0 || showReset || page.paged) && <div className={s.chips}>
        {page.paged && <a href={first}>{tr ? "İlk sayfa" : "First page"}</a>}
        {chips.map(key => {
          const name = key === "q" ? query.q : key === "inStock" ? tr ? "Stokta" : "In stock" :
              (key === "maxTotal" ? "≤ " + query.currency + " " : key === "maxWeight" ? "≤ g " : "") +
              String(query[key]).split(",").map(value => key === "form" || key === "driver" || key === "enclosure" ? label(key,value,tr) : value).join(", ");
          if (key === "form" || (emptyReset && singleReset)) return <span key={key}>{name}</span>;
          return <a key={key} href={browseUrl(query,{ [key]:undefined })}
            aria-label={(tr ? "Filtreyi kaldır " : "Remove filter ") + name}>
            {name}<Icon name="close" size={14}/></a>;
        })}
        {showReset && <a href={clean}>{tr ? "Temizle" : "Clear"}</a>}
      </div>}
      {page.synthetic && <p className={s.notice}>{tr ? "Örnek katalog · Teklifler temsilidir." : "Demo catalog · Sample offers."}</p>}
      {!priced && items.length > 0 && <p className={s.notice}>{tr ? "Bu sayfadaki modellerde teslimat dahil fiyat yok." :
        "No model on this page has a delivered price yet."}</p>}
      {!page.facets && <p role="status">{tr ? "Filtreler alınamadı." : "Filters unavailable."}</p>}
      <LibraryAlert library={library} tr={tr}/>
      <ul ref={grid} id="list" className={s.grid} data-list={list}>{items.map(item => {
        const {id,brand,model,form} = item.variant;
        const picked = chosen.includes(id), inside = !list && opened.includes(id);
        // Escape closes the open card from its story and from the buttons under it alike.
        return <li key={id} id={cardAnchor(id)} aria-label={brand + " " + model}
          onKeyDown={event => { if (inside && event.key === "Escape") { event.preventDefault(); fold(id); } }}><article className={s.tile}>
          <CardInside id={id} name={brand + " " + model} query={query} versions={page.versions} drafts={drafts} open={inside} depths={depths.current}
            change={now => now ? unfold(id) : fold(id)} expand={() => { fold(id); view(id); }}>
          <a className={s.title} href={detailUrl(query,id)}>
            <span className={s.brand} lang="en">{brand}</span><h2 className={s.model}>{model}</h2>
            <span className={s.info}>{label("form",form,tr)}</span><Icon name="expand" size={18}/>
          </a>
          <div className={s.photo}>
            {item.photo ? <Photograph photo={item.photo} model={model} tr={tr} compare waits={hidden}/> : <NoPhoto tr={tr} id={id}/>}
            <button type="button" aria-label={(tr ? "Hızlı incele " : "Quick view ") + model} onClick={() => view(id)}/>
          </div>
          <div className={s.facts}>
            {priced && <Lowest item={item} tr={tr}/>}
            <Connections item={item} tr={tr}/>
            {/* A delivered price stands alone. Any other card tells the maker's price or why there is none. The source of the model takes
                the place of that line, and the story of a card names it as well. A row of the list has no story, so it shows both. */}
            {/* What a model is takes the place of a price that nobody lists. */}
            {!delivered(item) && (item.listPrice || !item.facts?.length ? <ListPrice price={item.listPrice} tr={tr}/> :
              <small className={s.listed}>{item.facts.map(line => <span key={line}>{line}</span>)}</small>)}
            {(list || delivered(item)) && <ModelSources sources={item.identitySources} tr={tr}/>}
          </div>
          {!list && save(id,model)}
          </CardInside>
          <div className={s.meta}>
            {list ? <button type="button" onClick={() => view(id)}>{tr ? "Hızlı bak" : "Quick view"}<Icon name="arrow" size={15}/></button> :
              <button type="button" aria-expanded={inside} aria-controls={"story-" + id}
                aria-label={(inside ? tr ? "Kapat " : "Close " : tr ? "Devamı " : "More ") + brand + " " + model}
                onClick={() => inside ? fold(id) : unfold(id)}>
                {inside ? tr ? "Kapat" : "Close" : tr ? "Devamı" : "More"}<Icon name={inside ? "close" : "down"} size={15}/></button>}
            <label className={s.pick}><input type="checkbox" checked={picked} onChange={() => toggle(id)}
              aria-label={pickLabel(model,tr)}/>
              <Icon name={picked ? "check" : "compare"} size={17}/><span data-other={pickName(!picked,tr)}>{pickName(picked,tr)}</span>
            </label>
          </div>
          {/* A list row ends with the bookmark, so the keyboard reaches it last as the eye does. */}
          {list && save(id,model)}
        </article></li>;
      })}</ul>
      {/* The page is past the end of the list, nothing matches a filter or a search, or the catalog itself holds no model. Each has its own way on. */}
      {!items.length && <div className={s.empty}>
        <h2>{gone ? tr ? "Bu sayfada model kalmadı" : "No models are left on this page" : emptyReset ? tr ? "Eşleşme bulunamadı" : "No results" : tr ? "Katalog şu an boş" : "The catalog is empty right now"}</h2>
        <a href={gone ? leaf(query,Math.min(page.last,now-1)) : emptyReset ? clean : "/" + query.lang}>{gone ? tr ? "Son sayfayı aç" : "Open the last page" : emptyReset ? tr ? "Tüm modeller" : "All models" : tr ? "Ana sayfaya dön" : "Back to home"}</a>
      </div>}
      {(page.next || page.last > 1 && !gone) && <Pages query={query} last={page.last} next={page.next}/>}
      <footer className={s.footer}><span>{placeName(destination,tr)} · {destination.currency}</span>
        <button className={m.topLink} onClick={rise}>{tr ? "Başa dön" : "Back to top"}<Icon name="up" size={15}/></button>
      </footer>
    </div>
    {chosen.length > 0 && <form className={s.dock} method="get" action={"/"+query.lang+"/compare"}>
      {Object.entries(destination).map(([name,value]) => <input type="hidden" key={name} name={name} value={value}/>)}
      {!replacement && <button type="button" className={s.count} aria-expanded={tray} onClick={() => showTray(!tray)}>
        {tr ? chosen.length + " model seçili" : chosen.length + " selected"}<Icon name="up" size={14}/></button>}
      <div className={s.picks}>{chosen.map((id,i) => <div key={id}>
        <input type="hidden" name="id" value={id}/>
        {i > 0 && <button type="button" aria-labelledby={"tray-lead-" + i + " tray-pick-" + i}
          onClick={() => choose([id,...chosen.filter(v => v !== id)])}>
          <span id={"tray-lead-" + i}>{tr ? "Referans yap" : "Use as reference"}</span></button>}
        <button type="button" aria-labelledby={replacement ? undefined : "tray-drop-" + i + " tray-pick-" + i}
          onClick={() => replacement ? choose(chosen.with(i,replacement)) : toggle(id)}>
          {replacement ? tr ? "Değiştir " : "Replace " : <span id={"tray-drop-" + i} hidden>{tr ? "Çıkar" : "Remove"}</span>}
          <span id={"tray-pick-" + i}>{names.get(id) ?? <SelectedModel id={id} page={base}/>}</span>
          <Icon name={replacement ? "check" : "close"} size={14}/>
        </button>
      </div>)}</div>
      {/* The same button turns into the submit button and keeps the focus, so the cancel click must end here. */}
      {replacement ? <button type="button" onClick={event => { event.preventDefault(); setReplacement(""); }}>{tr ? "Beş model seçili · Vazgeç" : "Five selected · Cancel"}</button> :
        <button className={s.primary} disabled={chosen.length < 2}>
          {chosen.length < 2 ? oneMore(tr) : tr ? "Karşılaştır" : "Compare products"}</button>}
    </form>}
    {filters && page.facets && <Filters query={query} {...page.facets} offered={offered} close={() => setFilters(false)}/>}
    {index >= 0 && <Modal tr={tr} title={items[index].variant.model} close={() => view("")} move={items.length > 1 ? change : undefined}>
      <div className={s.viewer} tabIndex={-1} role="region" aria-label={tr ? "Hızlı inceleme" : "Quick view"}>
        <QuickView key={current} versions={page.versions} drafts={drafts} id={current} query={query} href={detailUrl(query,current)}>
          {save(current,items[index].variant.model)}
          <Compare picked={chosen.includes(current)} toggle={() => toggle(current)} tr={tr} name={items[index].variant.model}/>
        </QuickView>
        {items.length > 1 && <div className={s.pager}>
          <button aria-label={tr ? "Önceki model" : "Previous model"} onClick={() => change(-1)}><Icon name="back"/></button>
          <span>{index+1} / {items.length}</span>
          <button aria-label={tr ? "Sonraki model" : "Next model"} onClick={() => change(1)}><Icon name="arrow"/></button>
        </div>}
      </div>
    </Modal>}
    </div>
  </div>;
}
