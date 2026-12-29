import { createContext, use, useEffect, useLayoutEffect, useRef, useId, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Icon, Crest } from "./Icons";
import { ModelSources, NoPhoto, Photograph } from "./Photograph";
import { browseUrl, cardAnchor, compareUrl, describe, detailUrl, factName, kinds, label, lands, money, photos, radio, wired, type Product, type Field, type Listing } from "./catalogDesign";
import { entryUrl, homeMarket, sections, workspaceUrl } from "./journey";
import { memberIn, useAccount, useDeparture } from "./Studio";
import type { Panel } from "./account";
import { capacity, selection } from "./selection";
import { Signal } from "./Signal";
import { Pending, retryName } from "./Pending";
import { Comments, type useDrafts } from "./Comments";
import { stopVideo, Story, VideoReview } from "./Story";
import { LocalTime } from "./Reading";
import { catalog, CatalogError, displayTime, snapshotOf, type Page } from "./catalog";
import { hold, watchDisplay } from "./display";
import s from "./atelier.module.css";
import c from "./studio.module.css";

const places = {
  home:["Ana sayfa","Home"], catalog:["Katalog","Catalog"], collection:sections.collection, research:sections.research
} as const;

/** The wave under one name of the menu, as wide as that name. A press puts it under the chosen name and it slides there from where it stood,
 * so the next page finds it in its place. See `slide` in the styles. A page that stays puts it back at once. */
function Mark({ last, pressed }: { last: RefObject<DOMRect | null>; pressed: boolean }) {
  const own = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const mark = own.current!, from = last.current;
    if (pressed && from) {
      const to = mark.getBoundingClientRect();
      mark.style.setProperty("--from",`translate(${from.left-to.left}px,${from.top-to.top}px) scaleX(${from.width/to.width})`);
    }
    // The screen goes on with the slide until the next page is there. That page takes it over by the clock, with the shape of the wave. See root.tsx.
    const pass = () => {
      const [slide] = mark.getAnimations(), shape = getComputedStyle(mark,"::before").clipPath;
      try {
        // A page can leave before the first frame of its slide, and the slide has no start yet.
        sessionStorage.setItem("mark", JSON.stringify({ shape, from:slide && mark.style.getPropertyValue("--from"),
          start:slide && Date.now() - performance.now() + Number(slide.startTime ?? performance.now()) }));
      } catch { /* The mark then goes on from where it was. */ }
    };
    if (pressed) addEventListener("pageswap", pass);
    // Also halfway, when another name is pressed.
    return () => { removeEventListener("pageswap", pass); last.current = mark.getBoundingClientRect(); };
  }, [pressed]);
  return <i className={s.seat} aria-hidden="true"><b ref={own} className={s.mark}/></i>;
}

/** Omit `place` on the sign-in screens. They keep the wordmark, one way back, language and theme. */
// With "elsewhere" the navigation is drawn and no item is the current one.
export function Masthead({ tr, place, inside = false, page = homeMarket(tr ? "tr" : "en"), other, back, member }: {
  tr: boolean; place?: keyof typeof places | "account" | "elsewhere"; inside?: boolean; page?: Page; other?: string | null; back?: string; member?: boolean;
}) {
  const [night, setNight] = useState<boolean>();
  const [leaving, leave] = useDeparture();
  const [next, choose] = useState<string>();
  const last = useRef<DOMRect>(null), marked = leaving ? next : place;
  function theme(dark: boolean) {
    setNight(dark);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }
  useEffect(() => {
    try { theme(localStorage.getItem("catalog.theme") === "dark"); } catch { theme(false); }
    return () => { delete document.documentElement.dataset.theme; };
  }, []);
  // The pressed name lights up at once, and the mark leaves for it.
  function light(event: MouseEvent<HTMLElement>) {
    const link = event.target instanceof Element && event.target.closest("a[data-place]");
    if (!(link instanceof HTMLAnchorElement) || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    // A link to the open section only changes the fragment, and no document follows.
    if (link.hash && link.pathname === location.pathname && link.search === location.search) return;
    // A page without a mark has no place for it to come from.
    last.current = null;
    choose(link.dataset.place);
    leave();
  }
  const signIn = member === false && place !== "account";
  const item = (key: NonNullable<typeof place>) => ({
    "aria-current":place !== key ? undefined : inside ? "true" as const : "page" as const,
    "data-place":key === "account" && signIn ? undefined : key, "data-next":leaving && next === key ? "" : undefined
  });
  const dot = (key: typeof place) => marked === key && <Mark last={last} pressed={leaving}/>;
  const links = { home:"/" + page.lang, catalog:browseUrl(page,{}),
    collection:workspaceUrl("collection",page)!, research:workspaceUrl("research",page)! };
  const names = [tr ? "Hesabım" : "Account", tr ? "Giriş yap" : "Sign in"];
  return <header className={s.head} data-leaving={leaving || undefined}><div className={s.wrap} onClick={light}>
    <a className={s.logo} lang="en" href={links.home}><Crest/>The Audiophile Catalog</a>
    {place ? <nav className={s.nav} aria-label={tr ? "Ana gezinme" : "Main navigation"}>
      {(Object.keys(links) as (keyof typeof links)[]).map(key =>
        <a key={key} href={links[key]} {...item(key)}>{places[key][tr ? 0 : 1]}{dot(key)}</a>)}
    </nav> : <div className={s.nav}>
      {back && <a href={back}><Icon name="back" size={16}/>{tr ? "Kataloğa dön" : "Back to catalog"}</a>}
    </div>}
    <div className={s.actions}>
      {other && <a href={other} hrefLang={tr ? "en" : "tr"} lang={tr ? "en" : "tr"}>{tr ? "English" : "Türkçe"}</a>}
      {place && <a className={s.account} href={signIn ? entryUrl("login",{ area:"account",page,ids:[] }) : workspaceUrl("account",page)!}
        aria-label={names[+signIn]} {...item("account")}>
        <Icon name="user"/>{/* Both labels share one cell, so the answer from the account service moves nothing. */}
        <span>{names.map((name,i) => <span key={name} data-off={+signIn !== i || undefined}>{name}</span>)}</span>{dot("account")}
      </a>}
      <button type="button" className={s.theme} disabled={night === undefined}
        aria-label={tr ? "Koyu tema" : "Dark theme"} aria-pressed={night}
        onClick={() => {
          theme(!night);
          try { localStorage.setItem("catalog.theme", night ? "light" : "dark"); } catch { /* Per document. */ }
        }}>
        <Icon name="moon"/><Icon name="sun"/>
      </button>
    </div>
  </div></header>;
}

function canNavigate(e: React.KeyboardEvent) {
  const control = e.target instanceof Element && e.target.closest("button");
  if (control && !control.parentElement?.classList.contains(s.angles) &&
      !control.parentElement?.classList.contains(s.pager)) return false;
  return !e.defaultPrevented && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
    (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
    !(e.target instanceof Element && e.target.closest("a, input, textarea, select, summary, [contenteditable]"));
}

export function Gallery({ product, tr, dark, waits }: { product: Product; tr: boolean; dark?: boolean; waits?: boolean }) {
  const pictures = photos(product);
  const [selected, select] = useState("");
  const first = useRef<React.Touch | null>(null);
  if (!pictures.length) return <div className={s.pictures}><NoPhoto tr={tr} id={product.variant.id}/></div>;
  const index = Math.max(0, pictures.findIndex(photo => photo.url === selected));
  function step(by: number) {
    select(pictures[(index + pictures.length + by) % pictures.length].url);
  }
  return <div className={s.pictures} role="group" aria-label={tr ? "Ürün fotoğrafları" : "Product photos"}
    onTouchStart={event => { first.current = event.touches.length === 1 ? event.touches[0] : null; }}
    onTouchCancel={() => { first.current = null; }}
    onTouchEnd={event => {
      const start = first.current;
      first.current = null;
      const end = event.changedTouches[0];
      if (!start || event.touches.length || event.changedTouches.length !== 1 || start.identifier !== end.identifier) return;
      const dx = start.clientX - end.clientX;
      const dy = start.clientY - end.clientY;
      if (Math.abs(dx) > 54 && Math.abs(dx) > 1.5 * Math.abs(dy)) step(Math.sign(dx));
    }}
    onKeyDown={e => {
      if (pictures.length > 1 && canNavigate(e)) {
        e.stopPropagation();
        e.preventDefault();
        step(e.key === "ArrowLeft" ? -1 : 1);
      }
    }}>
    <Photograph key={pictures[index].url} photo={pictures[index]} tr={tr} dark={dark} waits={waits}
      model={product.variant.model + (index ? " · " + (index+1) : "")} />
    {pictures.length > 1 && <div className={s.angles}>
      <button type="button" onClick={() => step(-1)} aria-label={tr ? "Önceki fotoğraf" : "Previous photo"}><Icon name="back" size={16}/></button>
      {pictures.map((photo, i) => <button key={photo.url} type="button" aria-pressed={i === index}
        onClick={() => select(photo.url)} aria-label={(tr ? "Fotoğraf " : "Photo ") + (i+1)}>{i+1}</button>)}
      <button type="button" onClick={() => step(1)} aria-label={tr ? "Sonraki fotoğraf" : "Next photo"}><Icon name="arrow" size={16}/></button>
    </div>}
  </div>;
}

export function References({ field }: { field: Field }) {
  return <small className={s.proofs}>{field.proofs.map(p =>
    <a data-field-proof="" key={p.source} href={p.url} rel="noreferrer">{p.source === p.license ? p.source : p.source + " · " + p.license}</a>)}</small>;
}

function specifications(product: Pick<Product,"fields" | "variant">, tr: boolean) {
  const specs = product.fields?.flatMap(field => {
    const row = describe(field, tr, product.variant.form);
    return row ? [{field, ...row}] : [];
  }) ?? [];
  return specs.sort((a,b) => kinds.indexOf(a.field.value.kind) - kinds.indexOf(b.field.value.kind));
}

export function Connections({ item, tr }: { item: Listing; tr: boolean }) {
  const rows = specifications(item,tr);
  if (!rows.length) return null;
  const cabled = rows.some(row => row.field.value.kind !== "wireless");
  const wireless = rows.find(row => row.field.value.kind === "wireless");
  const summary = [cabled && (tr ? "Kablolu" : "Wired"), wireless?.value].filter(Boolean).join(" · ");
  return <details className={s.connections}>
    <summary>{summary}</summary>
    {rows.map(({field,title,value}) =>
      <div key={field.value.kind}>
        {title} · <strong>{value}</strong><References field={field}/>
      </div>)}
  </details>;
}

/** With `beside` the list holds every value that one of the compared models has, so every column has the same rows in the same order. */
export function Specs({ product, tr, beside }: { product: Product; tr: boolean; beside?: Product[] }) {
  const specs = specifications(product,tr), told = beside?.flatMap(row => specifications(row,tr)) ?? specs;
  const rows = kinds.filter(kind => told.some(({ field }) => field.value.kind === kind));
  const has = (...any: string[]) => specs.some(({ field }) => any.includes(field.value.kind));
  // A pair of earbuds without any word about a cable has none. A wired model has no radio, and no battery unless its maker names one.
  const cabled = ["device-plug","headphone-plug","cable"];
  const without = product.variant.form === "wireless-in-ear" ? has(...cabled) ? [] : cabled : wired(specs.map(({ field }) => field.value.kind)) ? [...radio,"battery"] : [];
  // A value with one source is mostly one of many from the same page, so each page stands once under the list, with its earliest day. The page with
  // the most values comes first, and any other page names its own. A value with more sources names them itself.
  const pages = new Map<string, typeof specs>();
  for (const row of specs) if (row.field.proofs.length === 1) pages.set(row.field.proofs[0].url,[...pages.get(row.field.proofs[0].url) ?? [],row]);
  const sources = [...pages.values()].sort((a,b) => b.length - a.length).map((rows,i) => {
    const { source, url } = rows[0].field.proofs[0], [checkedAt] = rows.map(({ field }) => field.proofs[0].observedAt).sort();
    return { source, url, checkedAt, manufacturer:source.startsWith(product.variant.brand), about:i ? rows.map(({ title }) => title).join(", ") : undefined };
  });
  return <>
    <dl className={s.specs}>
      <div><dt>{tr ? "Yerleşim" : "Fit"}</dt><dd>{label("form",product.variant.form,tr)}</dd></div>
      {rows.map(kind => {
        const { field, value } = specs.find(({ field }) => field.value.kind === kind) ?? {};
        return <div key={kind}><dt>{factName(kind,tr)}</dt><dd>{value ?? <span className={s.info}>{without.includes(kind) ? tr ? "Yok" : "None" : tr ? "Belirtilmedi" : "Not stated"}</span>}
          {field && field.proofs.length > 1 && <References field={field}/>}</dd></div>;
      })}
    </dl>
    {/* A description brings the measured values with their source, so the empty list needs no word beside it. */}
    {!rows.length && !product.editorial?.length && <p>{tr ? "Doğrulanmış teknik veri bulunmuyor." : "No verified specifications available."}</p>}
    <ModelSources sources={product.identitySources} tr={tr}/>
    <ModelSources sources={sources} tr={tr}/>
  </>;
}

/** One sentence for a model without a delivered price: on a card, in a comparison and on a product page. */
export const noPrice = (tr: boolean) => tr ? "Teslimat dahil fiyat yok." : "No delivered price yet.";

export function Lowest({ item, tr }: { item: Listing; tr: boolean }) {
  const quote = item.lowestOffer;
  if (!quote || item.lowestTotal == null) return <p className={s.quote}>{noPrice(tr)}</p>;
  return <div className={s.quote}>
    <strong>{money(item.lowestTotal,quote.currency,tr)}</strong>
    {" · "}{label("condition", quote.condition, tr)}
    <small>{quote.url ? <a href={quote.url} rel="noreferrer">{quote.source}</a> : quote.source} · <LocalTime day value={quote.observedAt} tr={tr}/></small>
  </div>;
}

/** The price the maker lists on its own page, or the reason why there is none. It is no offer of a store, so it names a country and a day,
    never a total, and nothing sorts by it or watches it. With the class of a page block it also names the seller, links the page and tells the tax. */
export function ListPrice({ price, tr, block }: { price: Product["listPrice"]; tr: boolean; block?: string }) {
  const none = tr ? "Doğrulanmış üretici fiyatı henüz yok." : "No verified maker's price yet.";
  if (!price) return block ? <div className={block}>{none}</div> : <small className={s.listed}>{none}</small>;
  const { amount, currency, country, status, seller, url, seen, taxIncluded } = price;
  const ended = status === "discontinued", end = tr ? "Üretimden kalktı" : "Discontinued";
  const known = amount != null && currency != null, day = <LocalTime value={seen + "T00:00:00Z"} tr={tr}/>;
  const line = known ? <>{block && ended && end + " · "}{ended ? tr ? "Son liste fiyatı" : "Last list price" : tr ? "Üretici fiyatı" : "Maker's price"}: <strong>{money(amount,currency,tr)}</strong></> : ended ? end + "." : tr ? "Üretici fiyat yayımlamıyor." : "The maker publishes no price.";
  const place = <>{lands[+tr](country)}<span className={s.seen}>, {day}</span></>;
  // A reason stands alone on a card: a day beside it would read as the day production ended.
  if (!block) return <small className={s.listed}><span>{line}</span>{known && <span>{place}</span>}</small>;
  return <div className={block}>{line}
    <div><a href={url} rel="noreferrer">{seller}</a> · {known ? place : <>{tr ? "Son kontrol: " : "Last checked: "}{day}</>}
      {known && taxIncluded != null && " · " + (taxIncluded ? tr ? "Vergi dahil" : "Tax included" : tr ? "Vergi hariç" : "Tax not included")}</div>
  </div>;
}

/** What was pressed on one mark and is not on the list yet. It is `early` until the account answers, and `refused` once the server said no, with the number of that news. */
type Wish = { saved: boolean; page: Page; early?: true; refused?: number };

/** The member's collection, read once for a page. A card, the quick view and a product page save through it. Each press is the matter of its
 * own mark: the others, the top bar and the list they came from stay as they are. The top bar and the comments take their session from here
 * too. A page without `marks` reads nothing else. Sign-in returns to `place`: this page and, on the catalog, the card of the pressed model.
 * The address rule writes the place again from its parts and keeps a card for the catalog only. */
export function useLibrary(marks = true, place = (id: string) => location.pathname + location.search + "#" + cardAnchor(id)) {
  const [panel, show] = useState<Panel>({ kind:"loading" });
  const [, redraw] = useState(0);
  const { current:wishes } = useRef(new Map<string, Wish>()), news = useRef(0), member = useRef<boolean>(undefined);
  const { controller, saved } = useAccount(view => {
    // The account is read anew: another login, or a page on its way out. The marks of the last one go with it.
    if (view.kind === "loading") wishes.clear();
    member.current = memberIn(view,member.current);
    show(view);
    for (const [id,{ early, saved, page }] of [...wishes]) if (early) {
      wishes.delete(id);
      if (view.kind === "member" && view.collection) void send(id,saved,page);
      else if (view.kind === "signed-out") enter(id,page);
    }
  },marks ? 1 : 0);
  const collection = panel.kind === "member" ? panel.collection : null, guest = panel.kind === "signed-out";
  const ids = new Set(collection?.map(item => item.variantId));
  const offline = panel.kind === "unavailable" || panel.kind === "member" && !collection;
  const wish = (id: string) => { const one = guest || offline ? undefined : wishes.get(id); return one?.refused ? undefined : one; };
  // An early press is not sent yet, so nothing says that it is saved.
  const has = (id: string) => { const one = wish(id); return one && !one.early ? one.saved : ids.has(id); };
  const refused = [...wishes].filter(([id,one]) => one.refused && (guest || one.saved !== ids.has(id)));
  function keep(id: string, wish?: Wish) {
    if (wish) wishes.set(id,wish); else wishes.delete(id);
    redraw(value => value + 1);
  }
  const enter = (id: string, page: Page) =>
    location.assign(entryUrl("login", { area:"account", page, ids:[], back:place(id) }));
  async function send(id: string, wanted: boolean, page: Page) {
    const wish: Wish = { saved:wanted, page };
    keep(id,wish);
    let done = false;
    try { done = !!await controller.current?.setCollected(id,wanted); } catch { /* The mark goes back and the page says so. */ }
    // A later press speaks for this mark now, or another login does.
    if (wishes.get(id) !== wish) return;
    keep(id,done ? undefined : { ...wish, refused:++news.current });
    if (done) saved.current?.postMessage("refresh");
  }
  function toggle(id: string, page: Page) {
    if (offline) return;
    if (guest) return enter(id,page);
    // Before the answer nobody knows what is saved. A second press only takes the first one back.
    if (panel.kind === "loading") return keep(id,wishes.has(id) ? undefined : { saved:true, page, early:true });
    void send(id,!has(id),page);
  }
  // Nobody knows who is here until the account answers. A guest has no login, and that is known as well.
  return { has, count:collection?.length, waits:(id: string) => !!wish(id), early:(id: string) => !!wish(id)?.early, toggle, offline, guest, refused:new Map(refused.map(([id,one]) => [id,one.refused!])), failed:refused.length && news.current, signedIn:member.current,
    login:guest ? null : panel.kind === "member" ? controller.current?.login() : undefined,
    /** Asks again who reads. What is on the page stays until another login answers. */
    renew() { void controller.current?.renew(); },
    retry(only?: string[]) {
      if (offline) void controller.current?.refresh();
      else for (const [id,{ saved, page }] of refused) if (only && !only.includes(id)) continue; else if (guest) enter(id,page); else void send(id,saved,page);
    } };
}

type Library = ReturnType<typeof useLibrary>;

/** The bookmark of one model. It shows its press at once. Only an answer that is slow to come shows a wait, on the pressed mark alone.
 * A press before the account has answered can only wait, and it says so at once. */
export function Save({ library, id, name, page, tr }: { library: Library; id: string; name: string; page: Page; tr: boolean }) {
  const saved = library.has(id), waits = library.waits(id), [slow, wait] = useState(false);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => wait(true),400);
    return () => { clearTimeout(timer); wait(false); };
  }, [waits]);
  return <button type="button" className={s.save} disabled={library.offline}
    aria-label={name + " · " + (library.offline ? tr ? "Koleksiyon alınamadı" : "Collection unavailable" :
      library.guest ? tr ? "Kaydetmek için giriş yap" : "Sign in to save" : saved ? tr ? "Koleksiyondan çıkar" : "Remove from collection" :
      // Also until the account answers. Nobody is asked to sign in before that.
      tr ? "Koleksiyona ekle" : "Save to collection")}
    aria-busy={waits && slow || library.early(id) || undefined} aria-pressed={saved} onClick={() => library.toggle(id,page)}>
    <Icon name="save" fill={saved}/>
  </button>;
}

const intoView = (words: HTMLElement | null) => words?.parentElement?.scrollIntoView({ block:"nearest" });

/** Says which of the two failed, the reading of the collection or a change to it, with the way to ask again.
    Near the pressed button, a refused change scrolls into view. A failed reading waits where it is: nobody pressed anything.
    Words for some models alone take their `ids`, and a `name` where the model does not stand beside them. Words for one model take the number of its `news`. `back` takes the focus of the button, which leaves with a press.
    Words `under` an open window are not seen. They keep their room, so the page does not move with the window. */
export function LibraryAlert({ library, tr, near, ids, name, news = library.failed, back, under }: {
  library: Library; tr: boolean; near?: boolean; ids?: string[]; name?: string; news?: number; back?: (button: HTMLElement) => void; under?: boolean;
}) {
  // Every refusal is news again, so it brings new words. The button beside them stays, with the keyboard on it.
  return (library.offline || !!library.failed) && <p role="alert" className={under ? s.unseen : undefined}>
    <span key={news} ref={near && news ? intoView : undefined}>{name && name + " · "}
      {library.offline ? tr ? "Koleksiyon alınamadı." : "Collection unavailable." : tr ? "Koleksiyon güncellenemedi." : "Unable to update collection."}</span>{" "}
    <button type="button" onClick={event => { back?.(event.currentTarget); library.retry(ids); }}>{retryName(tr)}</button></p>;
}

/** The models chosen for a comparison. The tab keeps them from page to page. */
export function useChosen() {
  const [ids, set] = useState<string[]>([]);
  useEffect(() => {
    const read = () => { try { set(selection(sessionStorage).read()); } catch { /* A restricted tab keeps its selection in memory. */ } };
    // A page that the browser brings back whole has missed the choices made on the pages after it.
    const restore = (event: PageTransitionEvent) => { if (event.persisted) read(); };
    read();
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);
  function keep(next: string[]) {
    try { selection(sessionStorage).save(next); } catch { /* Storage disabled. */ }
    set(next);
  }
  const full = (id: string) => !ids.includes(id) && ids.length === capacity;
  /** Puts a model in or takes it out. A model that finds no room stays out, and the answer is false. */
  function toggle(id: string) {
    if (full(id)) return false;
    keep(ids.includes(id) ? ids.filter(key => key !== id) : [...ids,id]);
    return true;
  }
  return { ids, keep, full, toggle };
}

/** What a single chosen model asks for, in the tray of the catalog and on a product page. */
export const oneMore = (tr: boolean) => tr ? "Bir model daha seç" : "Choose one more";

/** The way on for a reader who has chosen as many models as fit, in the quick view and on a product page. */
export const Full = ({ page, ids, tr }: { page: Page; ids: string[]; tr: boolean }) =>
  <a href={compareUrl(page,ids)}>{tr ? "Beş model seçili · Karşılaştırmayı aç" : "Five selected · Open comparison"}</a>;

/** What the comparison choice of a model says on a card, in the quick view and on a product page: its action, or that the model is chosen. */
export const pickName = (picked: boolean, tr: boolean) => picked ? tr ? "Seçildi" : "Selected" : tr ? "Karşılaştır" : "Compare";

/** The name that a screen reader hears for the comparison choice of a model: the action and the model. */
export const pickLabel = (model: string, tr: boolean) => (tr ? "Karşılaştır " : "Compare ") + model;

/** The comparison choice of one model in the quick view and on a product page. A card has its own tick box.
    A screen reader hears the shown word first and then the unseen rest: the model, or the action and the model once the word says that it is chosen.
    The name is built from two pieces inside the button, as the buttons of the selection tray build theirs. */
export function Compare({ picked, toggle, tr, name, full = false, lead = false }: { picked: boolean; toggle: () => void; tr: boolean; name: string; full?: boolean; lead?: boolean }) {
  const id = useId();
  return <button className={lead && !picked && !full ? s.tune : undefined} aria-pressed={picked} aria-labelledby={id + " " + id + "-rest"} disabled={full} onClick={toggle}>
    <Icon name={picked ? "check" : "compare"}/><span id={id}>{pickName(picked,tr)}</span><span id={id + "-rest"} hidden>{picked ? pickLabel(name,tr) : name}</span>
  </button>;
}

/** A window over the page. One that is made before it is needed says with `open` when it shows, and it leaves as softly as it came. */
export function Modal({ title, children, close, tr, move, open }: {
  title: string; children: ReactNode; close: () => void; tr: boolean; move?: (step: number) => void; open?: boolean
}) {
  const node = useRef<HTMLDialogElement>(null);
  function leave() {
    const dialog = node.current!;
    if (open === undefined) return close();
    dialog.dataset.leaving = "";
    void Promise.allSettled(dialog.getAnimations().map(way => way.finished)).then(close);
  }
  // A window that is only made stands over nothing yet, so a player goes on until it shows.
  useEffect(() => { if (open !== false) stopVideo(); }, [open]);
  useLayoutEffect(() => {
    if (open === false) return;
    const opener = document.activeElement;
    const dialog = node.current!;
    if (open) {
      dialog.dataset.first = "";
      requestAnimationFrame(() => setTimeout(() => delete dialog.dataset.first));
    }
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({preventScroll: true});
    };
  }, [open]);
  return <dialog className={s.modal} ref={node} aria-label={title} onCancel={e => { e.preventDefault(); leave(); }}
    // The second press of a double one opened the window with its first and is not meant for it.
    onClick={event => { if (event.target === node.current && event.detail < 2) leave(); }}
    onKeyDown={e => {
      if (move && canNavigate(e)) {
        e.preventDefault();
        move(e.key === "ArrowLeft" ? -1 : 1);
      }
    }}>
    <button className={s.close} type="button" onClick={leave} aria-label={tr ? "Kapat" : "Close"}><Icon name="close"/></button>
    {children}
  </dialog>;
}

type Detail = { id: string; query: Page };
/** What a page of cards has once for all of them. Only the part of a card that shows it is drawn again with it. `snapshot` names the state of the
 * catalog that the list came from. */
export const Shared = createContext<{ library: Library; drafts: ReturnType<typeof useDrafts>; snapshot: string }>(null!);

/** The bookmark of a model of such a page. */
export const Saved = ({ id, name, query }: Detail & { name: string }) =>
  <Save library={use(Shared).library} id={id} name={name} page={query} tr={query.lang === "tr"}/>;

/** A product with a display deadline of its own. Another one never takes over the place of this one: each has its own card and its own view.
 * `room` is the part that stays while the product is read again. It fills the place of what left, so the reader keeps the place.
 * Without an `id` the model is still being looked for. */
function useProduct(id: string | undefined, { lang, market, shipTo, currency }: Page, room: RefObject<HTMLElement | null>) {
  const { snapshot } = use(Shared);
  const [answer, setAnswer] = useState<{ record?: Product | null; missing?: boolean; outdated?: boolean }>({});
  const [enter, start] = useState(true);
  const [attempt, again] = useState(0);
  const watch = useRef<ReturnType<typeof watchDisplay>>(null), last = useRef(snapshot), own = useRef<string>(undefined);
  // A player that runs keeps its place while the words above it are away.
  const held = useRef<number>(undefined), stands = () => room.current?.querySelector("iframe")?.getBoundingClientRect().top;
  useEffect(() => {
    if (!id) return;
    let ready = false;
    const stop = watch.current = watchDisplay(async signal => {
      const client = catalog(location.origin), current = await client.product({ lang, market, shipTo, currency }, id, signal);
      return { data: current.data!, snapshot: snapshotOf(current), remaining: displayTime(current), asked: client.asked };
    }, (page, error) => {
      own.current = page?.snapshot;
      if (page) ready = true;
      setAnswer({ record:page ? page.data : error ? null : undefined, missing:error instanceof CatalogError && error.status === 404 });
      if (error || !ready && !page) start(false);
    });
    return stop;
  }, [id, lang, market, shipTo, currency, attempt]);
  // The window comes in once, whenever its answer comes.
  useEffect(() => {
    const timer = setTimeout(() => start(false), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 540);
    return () => clearTimeout(timer);
  }, []);
  // The list has seen another state of the catalog than this answer, and something may have been taken back. What stands here leaves in the
  // same frame and is read again.
  useLayoutEffect(() => {
    if (last.current !== snapshot && own.current !== snapshot) {
      held.current = stands();
      hold(room.current,true,room.current?.parentElement!.scrollHeight);
      watch.current?.drop();
      setAnswer({ outdated:true });
    }
    last.current = snapshot;
  }, [snapshot]);
  useLayoutEffect(() => {
    const box = room.current;
    if (!box) return;
    box.style.paddingTop = "";
    if (answer.record !== undefined) hold(box,false);
    else if (answer.outdated && held.current !== undefined) box.style.paddingTop = Math.max(0,held.current - stands()!) + "px";
  }, [answer]);
  // Asking again stays where the reader is. It waits like a first request.
  const retry = () => { setAnswer({}); again(count => count + 1); };
  // Any news of the catalog outdates the page, so a video that the reader watches waits for the word of its own product.
  return { ...answer, clip:answer.record ? answer.record.reviewVideo ?? null : answer.outdated ? undefined : null, enter, retry };
}

/** Why a product has nothing to show here. One that left the catalog cannot be asked for again. */
function Unavailable({ missing, retry, tr }: { missing?: boolean; retry: () => void; tr: boolean }) {
  return missing ? <>{tr ? "Bu ürün katalogda yok." : "This product is not in the catalog."}</> :
    <>{tr ? "Ürün bilgisi alınamadı." : "Product unavailable."} <button type="button" onClick={retry}>{retryName(tr)}</button></>;
}

// What moved the focus last, a key or a pointer. A field shows its focus ring for both, so the ring cannot tell them apart.
let keyed = false;
if (typeof document !== "undefined") {
  document.addEventListener("keydown", () => { keyed = true; }, true);
  document.addEventListener("pointerdown", () => { keyed = false; }, true);
}

/** A refresh can remove the focused link. The surrounding region then takes the focus, so the keyboard still works. */
function keepFocus(content: HTMLElement, region: HTMLElement) {
  let focused: Node | null = null;
  const remember = (event: FocusEvent) => { focused = event.target instanceof Node ? event.target : null; };
  const observer = new MutationObserver(() => {
    if (!focused || focused.isConnected) return;
    focused = null;
    if (document.activeElement === document.body) region.focus({preventScroll: true});
  });
  content.addEventListener("focusin", remember);
  observer.observe(content, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    content.removeEventListener("focusin", remember);
  };
}

/** A card that comes back open with its page asks for nothing. It stands where it was read as soon as its story is long enough again, unless the reader touches the card or its buttons first. */
function putBack(box: HTMLElement, story: HTMLElement, depths: Map<string, number>, id: string) {
  // A card that hid on its way back to the front stands at its story.
  let want: number | undefined = Math.max(depths.get(id) ?? 0,box.clientHeight);
  const grown = new ResizeObserver(() => { if (want) box.scrollTop = want; if (want && box.scrollTop > want-1) rest(); });
  const rest = () => { want = undefined; grown.disconnect(); }, moves = ["wheel","pointerdown","keydown","click"], card = box.closest("li")!, stop = keepFocus(box,story);
  grown.observe(story);
  for (const move of moves) card.addEventListener(move,rest,{ passive:true });
  return () => {
    stop();
    // The page hid again before the story was back.
    if (want) depths.set(id,want);
    grown.disconnect();
    for (const move of moves) card.removeEventListener(move,rest);
  };
}

/**
 * The part of a catalog card above its buttons. The front fills it and the story follows below, where it cannot change the outer size.
 * A wheel or a trackpad opens the story by scrolling. The button opens it for a finger and the keyboard.
 */
export function CardInside({ id, query, name, open, depths, change, expand, children }: Detail & {
  name: string; open: boolean; depths: Map<string, number>; change: (open: boolean) => void; expand: () => void; children: ReactNode;
}) {
  const inside = useRef<HTMLDivElement>(null), start = useRef<HTMLDivElement>(null), last = useRef<EventTarget | null>(null), back = useRef(open);
  useLayoutEffect(() => {
    const box = inside.current!, story = start.current!;
    const quiet = back.current;
    back.current = false;
    if (!open) { box.scrollTop = 0; return; }
    if (quiet) return putBack(box,story,depths,id);
    if (!box.scrollTop) {
      // The keyboard waits at the story. From the box, the next Tab would reach the front and scroll the card back.
      story.focus({preventScroll:true});
      box.scrollTo({ top:box.clientHeight, behavior:matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
    return keepFocus(box,story);
  }, [open]);
  return <div ref={inside} id={"story-" + id} className={s.inside} data-open={open || undefined}
    onFocus={({ target, currentTarget:box }) => {
      const story = start.current!, again = target === last.current;
      last.current = target;
      // Only a stop the keyboard newly reached moves the card. A press leaves it alone, and so does the window coming back.
      // The story itself takes the keyboard when the card opens, and then the card is already on its way there.
      if (!open || !keyed || again || target === story) return;
      // The browser centres what the keyboard reached, which can leave half of each face. Before the next frame one face shows whole.
      requestAnimationFrame(() => {
        if (document.activeElement !== target) return;
        const face = !story.contains(target) ? 0 : box.scrollTop < box.clientHeight - 1 ? box.clientHeight : undefined;
        if (face === undefined) return;
        box.scrollTop = face;
        // The page was placed for where the stop stood before. In a short window it may now lie outside.
        target.scrollIntoView({ block:"nearest", inline:"nearest" });
      });
    }}
    onBlur={event => { if (event.relatedTarget) last.current = null; }}
    onScroll={({ currentTarget:box }) => {
      // On a phone the story takes both columns and the front takes one.
      box.toggleAttribute("data-front",!box.scrollTop);
      if (box.scrollTop > 0) { depths.set(id,box.scrollTop); if (!open) change(true); return; }
      // Back at the front. A field or a link in use keeps the story.
      const at = document.activeElement, used = at !== start.current && box.contains(at);
      if (open && !used) change(false);
    }}>
    {children}
    <div ref={start} className={s.story} {...(open && { tabIndex:-1, role:"region", "aria-label":name })}>{open && <CardStory id={id} query={query} name={name} expand={expand}/>}</div>
  </div>;
}

function CardStory({ id, name, query, expand }: Detail & { name: string; expand: () => void }) {
  const tr = query.lang === "tr", { library, drafts } = use(Shared);
  const room = useRef<HTMLDivElement>(null), { record, missing, clip, retry } = useProduct(id,query,room);
  // The conversation comes after the first answer. Earlier, the browser would hold it in place and scroll past the story.
  const [met, meet] = useState(false);
  if (record !== undefined && !met) meet(true);
  return <>
    <div className={s.crown}><strong>{name}</strong>
      <button type="button" onClick={expand} aria-label={(tr ? "Geniş aç " : "Open wide ") + name}><Icon name="expand" size={17}/></button></div>
    {record === null ? <p role="alert"><Unavailable missing={missing} retry={retry} tr={tr}/></p> :
      !record ? <Pending tr={tr} compact/> : <>
        {photos(record).length > 1 && <Gallery product={record} tr={tr}/>}
        <Specs product={record} tr={tr}/>
      </>}
    {met && <div ref={room} className={c.folds}>
      {record && <Story product={record} tr={tr}/>}
      <VideoReview clip={clip} tr={tr}/>
      <Comments product={id} drafts={drafts} reader={library} tr={tr}/>
    </div>}
  </>;
}

/** `beyond` stands beside the words for a product that has left the catalog, of which `missed` hears.
 * A refused save of this model, or a collection that cannot be read, is told under the buttons. Only a new refusal comes into view, and only once. */
export function QuickView({ id, query, href, children, beyond, missed }: Omit<Detail, "id"> & {
  id?: string; href: string; children: ReactNode; beyond?: ReactNode; missed?: () => void;
}) {
  const tr = query.lang === "tr", { library, drafts } = use(Shared), refused = library.refused.get(id!) ?? 0, told = useRef(library.failed);
  const panel = useRef<HTMLDivElement>(null), room = useRef<HTMLDivElement>(null);
  const { record, missing, clip, enter, retry } = useProduct(id,query,room);
  useEffect(() => { if (missing) missed?.(); }, [missing]);
  const phase = record === null ? "error" : !record || enter ? "loading" : "ready";
  // The product can leave for a while. The conversation next to it stays, with its draft.
  const [met, meet] = useState(false);
  useLayoutEffect(() => {
    const content = panel.current;
    const viewer = content?.parentElement;
    if (!content || !viewer) return;
    if (phase === "ready") meet(true);
    const dialog = viewer.closest("dialog");
    if (dialog && !met && !content.contains(document.activeElement)) dialog.scrollTop = 0;
    // React may remove focused links before effect cleanup, even on a same-version retry.
    if (dialog?.open && document.activeElement === document.body) viewer.focus({preventScroll: true});
    // Photo failures and source updates can remove a focused link without a phase change.
    return keepFocus(content,viewer);
  }, [phase]);
  const product = phase === "ready" && record;
  // The product can be read again under the reader, and the words come back with it.
  useEffect(() => { if (product && refused) told.current = refused; }, [product, refused]);
  return <div ref={panel} className={met || product ? s.details : undefined}>
    {product ? <div className={s.stage}><Gallery product={product} tr={tr}/></div> : phase === "error" ? <div className={s.empty} role="alert">
      <Unavailable missing={missing} retry={retry} tr={tr}/>{missing && beyond}
    </div> : <div role="status" className={s.wave} aria-label={tr ? "Yükleniyor" : "Loading"}><Signal/></div>}
    {(met || product) && <div className={s.copy} tabIndex={0} role="region" aria-label={tr ? "Ürün bilgileri" : "Product information"}>
      {product && <><span className={s.brand} lang="en">{product.variant.brand}</span><h2>{product.variant.model}</h2>
        <div className={s.controls}>{children}<a className={s.primary} href={href}>
          {tr ? "Ürünü incele" : "View product"}<Icon name="expand" size={17}/></a></div>
        {(library.offline || !!refused) && <LibraryAlert library={library} tr={tr} news={refused} near={refused > told.current} ids={[id!]}/>}
        <Specs product={product} tr={tr}/><Lowest item={product} tr={tr}/>{(product.listPrice || !!product.editorial?.length) && <ListPrice price={product.listPrice} tr={tr}/>}</>}
      <div ref={room} className={c.folds}>
        {product && <Story product={product} tr={tr}/>}
        <VideoReview clip={clip} tr={tr}/>
        <Comments product={id!} drafts={drafts} reader={library} tr={tr}/>
      </div>
    </div>}
  </div>;
}
