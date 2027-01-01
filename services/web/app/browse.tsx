import { Pending, retryName } from "./Pending";
import { memo, useEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { data, redirect, useLoaderData, useLocation } from "react-router";
import type { Route } from "./+types/browse";
import { keep as keepHere, kept, useCatalog } from "./useCatalog";
import { homeAddress, homeMarket, keepList } from "./journey";
import { distinguishTab } from "./selection";
import { catalog, CatalogError, displayTime, optionalSection, parsePage, snapshotOf, publicQuery, readOrigin, valueLimit, type Page } from "./catalog";
import { browseUrl, cardAnchor, detailUrl, facts, label, options, placeName, weights, type Field } from "./catalogDesign";
import { either } from "./account.ts";
import { report } from "./report.server";
import { isConnection } from "./connections.ts";
import { useDrafts } from "./Comments";
import { CardInside, Compare, Connections, Full, LibraryAlert, ListPrice, Lowest, Masthead, Modal, oneMore, pickLabel, pickName, QuickView, Saved, Shared, useChosen, useLibrary } from "./CatalogViews";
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
  return { ok: true as const, items, remaining, asked: reader.asked, snapshot: snapshotOf(page), partial: !filters,
    destination: { market, shipTo, currency }, facets: filters?.data ?? null,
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
  enclosure:{ enclosure:Object.keys(options.enclosure) }, connection:{ connection:["wireless"] }, maxWeight:{ maxWeight:1e6 } } satisfies Record<string, Partial<Page>>;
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
    if (![400, 404, 409, 422].includes(code)) report(error, request);
    const url = new URL(request.url);
    const reset = code === 409 && url.searchParams.has("after");
    url.searchParams.delete("after");
    const restart = reset ? url.pathname + url.search : undefined;
    return data({ ok: false as const, restart, invalid: refused(code) }, { status: refused(code) ? 400 : code === 409 ? 409 : 503 });
  }
}

const titles = { brand:["Marka","Brand"], form:["Yerleşim","Fit"], driver:["Sürücü","Driver"], enclosure:["Kabin","Enclosure"], connection:["Bağlantı","Connection"] } as const;
const asked = ["inStock","brand","form","connection","driver","enclosure","maxWeight","maxTotal"] as const;

/** The filters of the list. A group that no model can answer is left out. Each choice asks how many models would stay, and the button at the end
    says it. `marks` keeps what the form holds, as names and values, so the form can open again as it was. */
function Filters({ query, brands, forms, offered, total, snapshot, open, close, marks }: {
  query: Page; brands: string[]; forms: string[]; offered: string[]; total?: number | null; snapshot: string; open: boolean; close: () => void; marks: RefObject<string[][] | undefined>;
}) {
  const { market, shipTo, currency, lang, sort, q, limit } = query, tr = lang === "tr", form = useRef<HTMLFormElement>(null);
  // Once the form stands, its marks belong to the reader.
  const [start] = useState(() => marks.current ?? asked.flatMap(key => [query[key] || []].flat().map(value => [key as string, String(value)])));
  const [chosen, choose] = useState(start);
  const read = () => choose(marks.current = [...new FormData(form.current!)].filter(([, value]) => value)
    .map(([key, value]) => [key, key.startsWith("max") ? String(+value) : String(value)]));
  const first = (key: string) => start.filter(([name]) => name === key).map(([, value]) => value);
  const params = new URLSearchParams(publicQuery({ market, shipTo, currency, lang, sort, q, limit }));
  for (const [key, value] of chosen) params.append(key, value);
  let picked: Page | undefined;
  // The browser names a number that no list reads when the button is pressed.
  try { picked = parsePage(lang, params); } catch {}
  // An address may say that stock does not matter. That is no choice.
  const here = browseUrl({ ...query, inStock:query.inStock || undefined },{}), address = picked && browseUrl(picked,{});
  const [count, tell] = useState<{ address: string; snapshot: string; total?: number | null }>({ address:here, snapshot, total });
  // One question follows a pause of the hand, and the next choice takes it back. A list that changed meanwhile asks again.
  // Without an answer in three seconds the button only applies the choices.
  useEffect(() => {
    if (!picked || !address || address === count.address && snapshot === count.snapshot) return;
    if (address === here) return tell({ address, snapshot, total });
    const request = new AbortController(), question = { ...picked, limit:1 };
    const timer = setTimeout(() => catalog(location.origin).browse(question, either(request.signal, AbortSignal.timeout(3000)))
      .then(page => tell({ address, snapshot, total:page.total }), () => { if (!request.signal.aborted) tell({ address, snapshot }); }), 250);
    return () => { clearTimeout(timer); request.abort(); };
  }, [address, snapshot]);
  // While the answer is on its way the last one stays, dimmed.
  const waiting = !!address && (address !== count.address || snapshot !== count.snapshot), models = address ? count.total : undefined, none = models === 0;
  const held = (key: string) => chosen.filter(([name]) => name === key), many = held("brand").length > valueLimit;
  const answer = many ? tr ? "En çok " + valueLimit + " marka seçilebilir" : "Choose at most " + valueLimit + " brands" :
    none ? tr ? "Bu seçimle model yok" : "No model matches" :
    models ? tr ? models + " modeli göster" : "Show " + models + (models === 1 ? " model" : " models") : tr ? "Uygula" : "Apply filters";
  const shut = many || none && !waiting, tally = chosen.length > 0 && chosen.length + (tr ? " seçili" : " chosen");
  function fill(change: (field: HTMLInputElement) => void) {
    form.current!.querySelectorAll("input").forEach(change);
    read();
  }
  const title = (words: readonly [string,string], key: string) => <legend>{words[tr ? 0 : 1]}<b aria-hidden="true">{held(key).length || ""}</b></legend>;
  const choice = (name: string, value: string, text: string, on?: boolean) =>
    <label key={value} className={s.pick}><input type="checkbox" name={name} value={value} defaultChecked={on}/><span>{text}</span><Icon name="check" size={15}/></label>;
  const choices = (key: keyof typeof titles, entries: string[]) => {
    const names = new Map(entries.map(value => [value.toLowerCase(),value]));
    // An address may name a value that no model has. It stays, so it can be taken back.
    for (const value of first(key)) if (!names.has(value)) names.set(value,value);
    const list = [...names];
    if (key === "brand") list.sort(([a],[b]) => a < b ? -1 : 1);
    return list.length > 0 && <fieldset data-group={key}>{title(titles[key],key)}<div className={s.options}>
      {list.map(([value,text]) => choice(key,value,key === "brand" ? text : label(key,value,tr),first(key).includes(value)))}</div></fieldset>;
  };
  const most = (name: "maxWeight" | "maxTotal", words: readonly [string,string], unit: string, stops: number[]) =>
    (offered.includes(name) || first(name).length > 0) && <fieldset data-group={name}>{title(words,name)}<div className={s.options}>
      {stops.map(String).map(stop => { const on = held(name)[0]?.[1] === stop; return <button key={stop} type="button" aria-pressed={on}
        onClick={() => fill(field => { if (field.name === name) field.value = on ? "" : stop; })}>{stop} {unit}<Icon name="check" size={15}/></button>; })}
      <label className={s.amount}><input name={name} type="number" step="any" min="0.01" max="1000000000" defaultValue={first(name)[0]} placeholder={stops.length ? tr ? "Başka" : "Other" : undefined}
        aria-label={words[tr ? 0 : 1] + " (" + unit + ")"}/><span aria-hidden="true">{unit}</span></label></div></fieldset>;
  const every = (key: "driver" | "enclosure" | "connection") => offered.includes(key) ? Object.keys(options[key]) : [];
  return <Modal title={tr ? "Filtreler" : "Filters"} tr={tr} open={open} close={close}>
    <form ref={form} className={s.panel} onChange={read} onSubmit={event => {
      event.preventDefault();
      if (address && !shut) location.assign(address);
    }}>
      <header><h2>{tr ? "Filtreler" : "Filters"}</h2>
        <p>{tally}</p><span role="status">{!waiting && [tally, answer].filter(Boolean).join(", ")}</span>
        <button type="button" aria-disabled={!chosen.length} onClick={() => fill(field => { field.checked = false; if (field.type === "number") field.value = ""; })}>{tr ? "Temizle" : "Clear"}</button></header>
      <div className={s.choices}><div>
        {(offered.includes("inStock") || first("inStock").length > 0) && <div className={s.options} data-group="inStock">{choice("inStock","true",tr ? "Yalnız stoktakiler" : "In stock",first("inStock").length > 0)}</div>}
        {choices("brand",brands)}
        {choices("form",forms)}
        {choices("connection",every("connection"))}
        {choices("driver",every("driver"))}
        {choices("enclosure",every("enclosure"))}
        {most("maxWeight",["En fazla ağırlık","Maximum weight"],"g",weights)}
        {most("maxTotal",["Teslimat dahil en yüksek fiyat","Maximum delivered price"],currency,[])}
      </div></div>
      <footer><button className={s.primary} aria-disabled={shut} data-asking={waiting || undefined}>{answer}{!many && !none && <Icon name="arrow"/>}</button></footer>
    </form>
  </Modal>;
}

type Item = Awaited<ReturnType<typeof readBrowse>>["items"][number];
/** What the buttons of a card ask of the page. */
type Press = { view: (id: string) => void; fold: (id: string) => void; unfold: (id: string) => void; toggle: (id: string) => void };
// A page where no model has a price says so once, above the list. Its cards then carry no price line.
const delivered = (item: Item) => item.lowestOffer && item.lowestTotal != null;

/** One model of the list. It is drawn again when it changes itself, and not for the sake of another one. */
const Card = memo(function Card({ item, query, list, priced, picked, inside, waits, depths, back, press }: {
  item: Item; query: Page; list: boolean; priced: boolean; picked: boolean; inside: boolean; waits: boolean; depths: Map<string, number>; back: boolean; press: RefObject<Press>;
}) {
  const { id, brand, model, form } = item.variant, tr = query.lang === "tr", name = brand + " " + model;
  const save = <Saved id={id} name={model} query={query}/>;
  // Escape closes the open card from its story and from the buttons under it alike.
  return <li id={cardAnchor(id)} aria-label={name}
    onKeyDown={event => { if (inside && event.key === "Escape") { event.preventDefault(); press.current.fold(id); } }}><article className={s.tile}>
    <CardInside key={String(back)} id={id} name={name} query={query} open={inside} depths={depths}
      change={now => now ? press.current.unfold(id) : press.current.fold(id)} expand={() => { press.current.fold(id); press.current.view(id); }}>
    <a className={s.title} href={detailUrl(query,id)}>
      <span className={s.brand} lang="en">{brand}</span><h2 className={s.model}>{model}</h2>
      <span className={s.info}>{label("form",form,tr)}</span><Icon name="expand" size={18}/>
    </a>
    <div className={s.photo}>
      {item.photo ? <Photograph photo={item.photo} model={model} tr={tr} compare waits={waits}/> : <NoPhoto tr={tr} id={id}/>}
      <button type="button" aria-label={(tr ? "Hızlı incele " : "Quick view ") + model} onClick={() => press.current.view(id)}/>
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
    {!list && save}
    </CardInside>
    <div className={s.meta}>
      {list ? <button type="button" onClick={() => press.current.view(id)}>{tr ? "Hızlı bak" : "Quick view"}<Icon name="arrow" size={15}/></button> :
        <button type="button" aria-expanded={inside} aria-controls={"story-" + id}
          aria-label={(inside ? tr ? "Kapat " : "Close " : tr ? "Devamı " : "More ") + name}
          onClick={() => inside ? press.current.fold(id) : press.current.unfold(id)}>
          {inside ? tr ? "Kapat" : "Close" : tr ? "Devamı" : "More"}<Icon name={inside ? "close" : "down"} size={15}/></button>}
      <label className={s.pick}><input type="checkbox" checked={picked} onChange={() => press.current.toggle(id)}
        aria-label={pickLabel(model,tr)}/>
        <Icon name={picked ? "check" : "compare"} size={17}/><span data-other={pickName(!picked,tr)}>{pickName(picked,tr)}</span>
      </label>
    </div>
    {/* A list row ends with the bookmark, so the keyboard reaches it last as the eye does. */}
    {list && save}
  </article><i className={s.glow}/><i className={s.rim}/></li>;
});

export default function Browse({ params }: Route.ComponentProps) {
  const loaded = useLoaderData<typeof loader>(), place = useLocation();
  const { page, hidden, restart, error } = useCatalog(loaded, params, readBrowse);
  const tr = params.lang === "tr";
  const { ids: chosen, keep, full, toggle: flip } = useChosen();
  const [replacement, setReplacement] = useState("");
  const [tray, showTray] = useState(false);
  const [list, setList] = useState(false);
  // The panel is made when the pointer or the keyboard comes to its button, so most presses only have to show it. Shutting it drops what was not applied.
  const [filters, setFilters] = useState<boolean>();
  const [current, view] = useState("");
  const [opened, open] = useState<string[]>([]);
  // How far each open card was read. A page can take its cards away and bring them back.
  const depths = useRef(new Map<string, number>());
  // The cards of a visit that Back or a reload returns to. They come back open where they were read, and ask for nothing.
  const [visited, revisit] = useState<string[]>([]);
  // What was typed and marked but not sent. Content that leaves for a while takes the fields with it.
  const typed = useRef<string>(undefined), marks = useRef<string[][]>(undefined);
  const drafts = useDrafts();
  const grid = useRef<HTMLUListElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const library = useLibrary();
  const cards = useRef(opened);
  cards.current = opened;
  useEffect(() => {
    const before = Object.entries(kept<Record<string, number>>("catalog.cards") ?? {});
    if (before.length) {
      depths.current = new Map(before);
      const ids = before.map(([id]) => id);
      open(ids);
      revisit(ids);
    }
    const leave = () => {
      if (cards.current.length || before.length) keepHere("catalog.cards", Object.fromEntries(cards.current.map(id => [id, depths.current.get(id) ?? 0])));
    };
    window.addEventListener("pagehide",leave);
    return () => window.removeEventListener("pagehide",leave);
  }, []);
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
    setReplacement(flip(id) ? "" : id);
  }
  const press = useRef<Press>(null!);
  press.current = { view, fold, unfold, toggle };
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
  const priced = items.some(delivered);
  // The page may read a first price after its document was made.
  const offered = [...loaded.ok ? loaded.offered : [], ...priced ? ["inStock", "maxTotal"] : []];
  const base = { ...destination, lang: query.lang };
  // A chosen model on this page has its name at hand. One from another page is read by its code.
  const names = new Map(items.map(row => [row.variant.id, row.variant.brand + " " + row.variant.model]));
  const clean = browseUrl(base,{});
  const index = items.findIndex(row => row.variant.id === current);
  const change = (step: number) => view(items[(index + step + items.length) % items.length].variant.id);
  const selected = ["brand","connection","driver","enclosure","form","maxWeight","maxTotal","inStock","q"] as const;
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
  return <div className={s.site}>
    <Masthead tr={tr} place="catalog" page={base} other={browseUrl(query,{lang:tr ? "en" : "tr", page:query.page})} member={member}/>
    {hidden && <Pending tr={tr}/>}
    <Shared value={{ library, drafts, snapshot:page.snapshot }}><div className={s.rise} hidden={hidden}>
    <div className={s.banner}><div className={s.wrap}>
      <div className={s.intro}>
        <h1>{tr ? "Kulaklıklar" : "Headphones"}</h1>
        <form className={s.search} role="search" onSubmit={event => {
          event.preventDefault();
          location.assign(browseUrl(query, { q: input.current?.value.trim() || undefined }));
        }}>
          <button type="submit" aria-label={tr ? "Ara" : "Search"}><Icon name="search"/></button>
          <input ref={input} name="q" maxLength={100} type="search" defaultValue={typed.current ?? query.q} onInput={event => { typed.current = event.currentTarget.value; }}
            aria-label={tr ? "Model veya marka ara" : "Search model or brand"}
            placeholder={tr ? "Model veya marka ara" : "Search model or brand"}/>
          <kbd aria-hidden="true">/</kbd>
          {[...new URLSearchParams(publicQuery({ ...query, q:undefined, page:undefined }))].map(([name,value]) => <input key={name + value} type="hidden" name={name} value={value}/>)}
        </form>
      </div>
    </div></div>
    <div className={filters || index >= 0 || hidden ? s.wrap : s.wrap + " " + m.ready}>
      <div className={s.bar}>
        <button className={s.filters} disabled={!page.facets} onPointerEnter={() => setFilters(now => now ?? false)} onFocus={() => setFilters(now => now ?? false)} onClick={() => setFilters(true)}><Icon name="filter" size={18}/>{tr ? "Filtreler" : "Filters"}</button>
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
              String(query[key]).split(",").map(value => key === "form" || key === "driver" || key === "enclosure" || key === "connection" ? label(key,value,tr) : value).join(", ");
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
      <LibraryAlert library={library} tr={tr} under={index >= 0}/>
      <ul ref={grid} id="list" className={s.grid} data-list={list}>{items.map(item => {
        const { id } = item.variant;
        return <Card key={id} item={item} query={query} list={list} priced={priced} picked={chosen.includes(id)} inside={!list && opened.includes(id)}
          waits={hidden && !!item.photo} depths={depths.current} back={visited.includes(id)} press={press}/>;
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
    {filters !== undefined && page.facets && <Filters query={query} {...page.facets} offered={offered} total={page.total} snapshot={page.snapshot} open={filters} marks={marks}
      close={() => { marks.current = undefined; setFilters(undefined); }}/>}
    {index >= 0 && <Modal tr={tr} title={items[index].variant.model} close={() => view("")} move={items.length > 1 ? change : undefined}>
      <div className={s.viewer} tabIndex={-1} role="region" aria-label={tr ? "Hızlı inceleme" : "Quick view"}>
        <QuickView key={current} id={current} query={query} href={detailUrl(query,current)}>
          <Saved id={current} name={items[index].variant.model} query={query}/>
          <Compare picked={chosen.includes(current)} full={full(current)} toggle={() => toggle(current)} tr={tr} name={items[index].variant.model}/>
          {full(current) && <Full page={query} ids={chosen} tr={tr}/>}
        </QuickView>
        {items.length > 1 && <div className={s.pager}>
          <button aria-label={tr ? "Önceki model" : "Previous model"} onClick={() => change(-1)}><Icon name="back"/></button>
          <span>{index+1} / {items.length}</span>
          <button aria-label={tr ? "Sonraki model" : "Next model"} onClick={() => change(1)}><Icon name="arrow"/></button>
        </div>}
      </div>
    </Modal>}
    </div></Shared>
  </div>;
}
