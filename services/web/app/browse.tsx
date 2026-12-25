import { Pending } from "./Pending";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { data, useLoaderData } from "react-router";
import type { Route } from "./+types/browse";
import { createAccount, type Panel } from "./account";
import { useCatalog } from "./useCatalog";
import { entryUrl } from "./journey";
import { capacity, distinguishTab, selection } from "./selection";
import { catalog, CatalogError, displayTime, optionalSection, parsePage, publicQuery, type Page } from "./catalog";
import { browseUrl, detailUrl, label, options } from "./catalogDesign";
import { isConnection } from "./connections.ts";
import { Connections, Lowest, Masthead, Modal, QuickView } from "./CatalogViews";
import { Icon } from "./Icons";
import { ModelSources, NoPhoto, Photograph } from "./Photograph";
import s from "./atelier.module.css";
import m from "./motion.module.css";

async function readBrowse(origin: string, url: URL, params: { lang?: string }, signal: AbortSignal) {
  const query = parsePage(params.lang ?? "", url.searchParams);
  const reader = catalog(origin);
  const [page, filters] = await Promise.all([
    reader.browse(query, signal),
    optionalSection(reader.filters(query, signal))
  ]);
  signal.throwIfAborted();
  const remaining = displayTime(page, filters);
  const items = page.data!.map(({ variant, formLabel, identitySources, photo, lowestOffer, lowestTotal, fields }) =>
    ({ variant, formLabel, identitySources, photo, lowestOffer, lowestTotal,
      fields: fields?.filter(f => isConnection(f.value.kind)) }));
  const { market, shipTo, currency } = query;
  return { ok: true as const, items, remaining, destination: { market, shipTo, currency }, facets: filters?.data ?? null,
    versions: { rightsVersion: page.rightsVersion, publicationVersion: page.publicationVersion },
    selection: { ...query, after: undefined }, paged: query.after !== undefined, synthetic: page.synthetic,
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

function useLibrary() {
  const [panel, show] = useState<Panel>({ kind:"loading" });
  const [busy, wait] = useState(false);
  const [failed, fail] = useState(false);
  const updates = useRef<BroadcastChannel | null>(null);
  const controller = useRef<ReturnType<typeof createAccount> | null>(null);
  useEffect(() => {
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("account-change") : null;
    const saved = typeof BroadcastChannel === "function" ? new BroadcastChannel("catalog-saved") : null;
    updates.current = saved;
    const clear = () => {
      controller.current?.clear();
      controller.current = null;
      wait(false);
      fail(false);
    };
    const reset = () => {
      clear();
      if (document.hidden) return;
      const next = createAccount(fetch, value => { if (next === controller.current) show(value); }, true);
      controller.current = next;
      void next.refresh();
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) reset(); };
    if (channel) channel.onmessage = reset;
    if (saved) saved.onmessage = reset;
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restore);
    reset();
    return () => {
      channel?.close();
      updates.current = null;
      saved?.close();
      document.removeEventListener("visibilitychange", reset);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restore);
      const old = controller.current;
      controller.current = null;
      old?.clear();
    };
  }, []);
  const collection = panel.kind === "member" ? panel.collection : null;
  const ids = new Set(collection?.map(item => item.variantId));
  const offline = panel.kind === "unavailable" || panel.kind === "member" && !collection;
  async function toggle(id: string, page: Page) {
    const api = controller.current;
    if (busy || !api || offline) return;
    if (!collection) {
      location.assign(entryUrl("login", { area:"account", page, ids:[] }));
      return;
    }
    wait(true);
    fail(false);
    try {
      const changed = await api.setCollected(id, !ids.has(id));
      if (api !== controller.current) return;
      if (changed) updates.current?.postMessage("refresh");
      else fail(true);
    } catch { if (api === controller.current) fail(true); }
    finally { if (api === controller.current) wait(false); }
  }
  return { ids, toggle, busy: busy || panel.kind === "loading" || offline, offline, failed, member: !!collection,
    retry() { fail(false); void controller.current?.refresh(); } };
}

function Filters({ query, brands, forms, close }: {query: Page; brands: string[]; forms: string[]; close: () => void}) {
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
      {(["brand","form","driver","enclosure"] as const).map((key,i) => {
        const entries = key === "brand" ? brands : key === "form" ? forms : Object.keys(options[key]);
        const values = new Map([...(query[key] ?? []), ...entries].map(v => [v.toLowerCase(),v]));
        return !values.size ? null : <fieldset key={key}>
          <legend>{(tr ? ["Marka","Yerleşim","Sürücü","Kabin"] : ["Brand","Fit","Driver","Enclosure"])[i]}</legend>
          <div className={s.options}>{[...values].map(([value,text]) =>
            <label key={value}><input type="checkbox" name={key} value={value}
              defaultChecked={query[key]?.includes(value)}/>{key === "brand" ? text : label(key,value,tr)}</label>)}</div>
        </fieldset>;
      })}
      <label>{tr ? "En fazla ağırlık (g)" : "Maximum weight (g)"}<input name="maxWeight" type="number" step="any" min="0" defaultValue={query.maxWeight}/></label>
      <label>{tr ? "En yüksek toplam" : "Maximum total"} ({query.currency})<input name="maxTotal" type="number" step="any" min="0" defaultValue={query.maxTotal}/></label>
      <label><input name="inStock" type="checkbox" value="true" defaultChecked={query.inStock}/>{tr ? "Yalnız stoktakiler" : "In stock"}</label>
      <button className={s.primary}>{tr ? "Uygula" : "Apply filters"}<Icon name="arrow"/></button>
    </form>
  </Modal>;
}

export default function Browse({ params }: Route.ComponentProps) {
  const { page, hidden } = useCatalog(useLoaderData<typeof loader>(), params, readBrowse);
  const tr = params.lang === "tr";
  const [chosen, setChosen] = useState<string[]>([]);
  const [replacement, setReplacement] = useState("");
  const [list, setList] = useState(false);
  const [filters, setFilters] = useState(false);
  const [current, inspect] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const library = useLibrary();
  useEffect(() => {
    let channel: BroadcastChannel | undefined;
    try {
      setChosen(selection(sessionStorage).read());
      setList(sessionStorage.getItem("catalog.layout") === "list");
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel("catalog-tabs");
        distinguishTab(sessionStorage, channel);
      }
    } catch { /* A restricted tab keeps its selection in memory. */ }
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey &&
        !document.querySelector("dialog[open]") && document.activeElement !== input.current) {
        event.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", focusSearch);
    return () => { channel?.close(); window.removeEventListener("keydown",focusSearch); };
  }, []);
  function choose(ids: string[]) {
    try { selection(sessionStorage).save(ids); } catch { /* Storage disabled. */ }
    setChosen(ids);
    setReplacement("");
  }
  function toggle(id: string) {
    if (chosen.includes(id)) choose(chosen.filter(key => key !== id));
    else if (chosen.length === capacity) { inspect(""); setReplacement(id); }
    else choose([...chosen,id]);
  }
  const waiting = hidden && <div className={s.site}><Pending tr={tr}/></div>;
  if (!page && hidden) return waiting;
  if (!page) return <div className={s.site}><div className={s.empty} role="alert">
    {tr ? "Katalog alınamadı." : "Catalog unavailable."}<a href={"/" + params.lang}>{tr ? "Yeniden başla" : "Start over"}</a>
  </div></div>;
  const { items, selection: query, destination } = page;
  const base = { ...destination, lang: query.lang };
  const clean = browseUrl(base,{});
  const previewKey = JSON.stringify([current, query.lang, query.market, query.shipTo, query.currency,
    page.versions.rightsVersion, page.versions.publicationVersion]);
  const index = items.findIndex(row => row.variant.id === current);
  const change = (step: number) => inspect(items[(index + step + items.length) % items.length].variant.id);
  const selected = ["brand","driver","enclosure","form","maxWeight","maxTotal","inStock","q"] as const;
  const active = selected.filter(key => query[key] !== undefined);
  const first = browseUrl(query,{});
  const allFits = browseUrl(query,{form:undefined});
  const fits = [["over-ear"], ["on-ear"], ["in-ear","wireless-in-ear"]].map(form => ({
    href:browseUrl(query,{form}), name:label("form",form[0],tr),
    current:query.form?.every(value => form.includes(value))
  }));
  const singleReset = active.length === 1 && browseUrl(query,{ [active[0]]:undefined }) === clean;
  const emptyReset = !items.length && first !== clean;
  const showReset = items.length > 0 && first !== clean && !singleReset;
  const chips = active.filter(key => {
    if (key === "q" && emptyReset && singleReset) return false;
    return key !== "form" || !fits.some(fit => fit.href === first);
  });
  function save(id: string, name: string) {
    const saved = library.ids.has(id);
    return <button type="button" className={s.save} disabled={library.busy}
      aria-label={name + " · " + (library.offline ? tr ? "Koleksiyon alınamadı" : "Collection unavailable" : library.member ? saved ? tr ? "Koleksiyondan çıkar" : "Remove bookmark" :
        tr ? "Koleksiyona ekle" : "Save to collection" : tr ? "Kaydetmek için giriş yap" : "Sign in to save")}
      aria-pressed={saved} onClick={() => void library.toggle(id, query)}>
      <Icon name="save" fill={saved}/>
    </button>;
  }
  return <>{waiting}<div className={s.site} hidden={hidden}>
    <Masthead tr={tr}/>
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
        <span className={s.result}>{items.length}{page.next ? "+" : ""} {tr || (items.length === 1 && !page.next) ? "model" : "models"}</span>
        <label className={s.sort}><span>{query.sort === "price-asc" ? tr ? "Artan fiyat" : "Lowest price" : "Model A-Z"}</span>
          <Icon name="down" size={14}/><select aria-label={tr ? "Sırala" : "Sort"} value={query.sort ?? "name"}
            onChange={event => location.assign(browseUrl(query,{ sort:event.target.value as Page["sort"] }))}>
            <option value="name">Model A-Z</option>
            <option value="price-asc">{tr ? "Artan fiyat" : "Lowest price"}</option>
          </select>
        </label>
        <div className={s.view}>{[false,true].map(value =>
          <button key={String(value)} aria-label={value ? tr ? "Liste" : "List" : tr ? "Izgara" : "Grid"}
            aria-pressed={list === value} onClick={() => {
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
      {!page.facets && <p role="status">{tr ? "Filtreler alınamadı." : "Filters unavailable."}</p>}
      {(library.offline || library.failed) && <p role="alert">{tr ? "Koleksiyon güncellenemedi." : "Unable to update collection."}{" "}
        <button type="button" onClick={library.retry}>{tr ? "Yeniden dene" : "Retry"}</button></p>}
      {!items.length && <div className={s.empty}><h2>{tr ? "Eşleşme bulunamadı" : "No results"}</h2>
        {emptyReset && <a href={clean}>{tr ? "Tüm modeller" : "All models"}</a>}
      </div>}
      <ul className={s.grid} data-list={list}>{items.map(item => {
        const {id,brand,model,form} = item.variant;
        const picked = chosen.includes(id);
        return <li key={id}><article className={s.tile}>
          <a className={s.title} href={detailUrl(query,id)}>
            <span className={s.brand} lang="en">{brand}</span><h2 className={s.model}>{model}</h2>
            <span className={s.info}>{label("form",form,tr)}</span><Icon name="expand" size={18}/>
          </a>
          <div className={s.photo}>
            {item.photo && !hidden ? <Photograph photo={item.photo} model={model} tr={tr} compare/> : <NoPhoto tr={tr}/>}
            <button type="button" aria-label={(tr ? "Hızlı incele " : "Quick view ") + model} onClick={() => inspect(id)}/>
          </div>
          <div className={s.facts}>
            <Lowest item={item} tr={tr}/>
            <Connections item={item} tr={tr}/>
            <ModelSources sources={item.identitySources} tr={tr}/>
          </div>
          <div className={s.meta}>
            <button onClick={() => inspect(id)}>{tr ? "Hızlı bak" : "Quick view"}<Icon name="arrow" size={15}/></button>
            <label className={s.pick}><input type="checkbox" checked={picked} onChange={() => toggle(id)}
              aria-label={(tr ? "Karşılaştır " : "Compare ") + model}/>
              <Icon name={picked ? "check" : "compare"} size={17}/><span>{picked ? tr ? "Seçildi" : "Selected" : tr ? "Karşılaştır" : "Compare"}</span>
            </label>
          </div>
          {save(id,model)}
        </article></li>;
      })}</ul>
      {page.next && <a className={s.next + " " + m.nextLink} href={page.next}>{tr ? "Sonraki" : "Next"}<Icon name="arrow"/></a>}
      <footer className={s.footer}><a className={m.inkLink} href={browseUrl(query,{lang:tr ? "en" : "tr"})} lang={tr ? "en" : "tr"}>{tr ? "English" : "Türkçe"}</a>
        <span>{destination.market} / {destination.shipTo} · {destination.currency}</span>
        <button className={m.topLink} onClick={() => scrollTo(0,0)}>{tr ? "Başa dön" : "Back to top"}<Icon name="up" size={15}/></button>
      </footer>
    </div>
    {chosen.length > 0 && <form className={s.dock} method="get" action={"/"+query.lang+"/compare"}>
      {Object.entries(destination).map(([name,value]) => <input type="hidden" key={name} name={name} value={value}/>)}
      {chosen.map((id,i) => <div key={id}>
        <input type="hidden" name="id" value={id}/>
        {i > 0 && <button type="button" aria-label={(tr ? "Referans yap " : "Use as reference ") + id}
          onClick={() => choose([id,...chosen.filter(v => v !== id)])}><Icon name="back" size={14}/></button>}
        <button type="button" onClick={() => replacement ? choose(chosen.with(i,replacement)) : toggle(id)}>
          {replacement && (tr ? "Değiştir " : "Replace ")}{id}<Icon name={replacement ? "check" : "close"} size={14}/>
        </button>
      </div>)}
      {replacement ? <button type="button" onClick={() => setReplacement("")}>{tr ? "Beş model seçili · Vazgeç" : "Five selected · Cancel"}</button> :
        <button className={s.primary} disabled={chosen.length < 2}>{tr ? "Karşılaştır" : "Compare products"}</button>}
    </form>}
    {filters && page.facets && <Filters query={query} {...page.facets} close={() => setFilters(false)}/>}
    {index >= 0 && <Modal tr={tr} title={items[index].variant.model} close={() => inspect("")} move={items.length > 1 ? change : undefined}>
      <div className={s.viewer} tabIndex={-1} role="region" aria-label={tr ? "Hızlı inceleme" : "Quick view"}>
        <QuickView key={previewKey} versions={page.versions} id={current} query={query} href={detailUrl(query,current)}>
          {save(current,items[index].variant.model)}
          <button aria-pressed={chosen.includes(current)} onClick={() => toggle(current)}>
            <Icon name={chosen.includes(current) ? "check" : "compare"}/>{tr ? "Karşılaştır" : "Compare"}
          </button>
        </QuickView>
        {items.length > 1 && <div className={s.pager}>
          <button aria-label={tr ? "Önceki model" : "Previous model"} onClick={() => change(-1)}><Icon name="back"/></button>
          <span>{index+1} / {items.length}</span>
          <button aria-label={tr ? "Sonraki model" : "Next model"} onClick={() => change(1)}><Icon name="arrow"/></button>
        </div>}
      </div>
    </Modal>}
  </div></>;
}
