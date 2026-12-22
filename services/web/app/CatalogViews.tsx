import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon, Crest } from "./Icons";
import { ModelSources, NoPhoto, Photograph } from "./Photograph";
import { describe, label, photos, type Product, type Field, type Listing } from "./catalogDesign";
import { Signal } from "./Signal";
import { catalog, displayTime, type Page } from "./catalog";
import { watchDisplay } from "./display";
import s from "./atelier.module.css";

export function Masthead({ tr, back }: { tr: boolean; back: string }) {
  const [night, setNight] = useState(false);
  function theme(dark: boolean) {
    setNight(dark);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }
  useEffect(() => {
    try { theme(localStorage.getItem("catalog.theme") === "dark"); } catch { theme(false); }
    return () => { delete document.documentElement.dataset.theme; };
  }, []);
  return <header className={s.head}><div className={s.wrap}>
    <a className={s.logo} href={tr ? "/tr" : "/en"}><Crest/>The Audiophile Catalog</a>
    <nav><a href={back} aria-current="location">{tr ? "Katalog" : "Catalog"}</a></nav>
    <div className={s.actions}>
      <a href="/account" className={s.library} aria-label={tr ? "Koleksiyonum" : "My collection"}>
        <Icon name="save"/><span>{tr ? "Koleksiyonum" : "My collection"}</span>
      </a>
      <button type="button" aria-label={tr ? "Koyu tema" : "Dark theme"} aria-pressed={night}
        onClick={() => {
          theme(!night);
          try { localStorage.setItem("catalog.theme", night ? "light" : "dark"); } catch { /* Per document. */ }
        }}><Icon name={night ? "sun" : "moon"} /></button>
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

export function Gallery({ product, tr, dark }: { product: Product; tr: boolean; dark?: boolean }) {
  const pictures = photos(product);
  const [selected, select] = useState("");
  const first = useRef<React.Touch | null>(null);
  if (!pictures.length) return <div className={s.pictures}><NoPhoto tr={tr}/></div>;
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
    <Photograph key={pictures[index].url} photo={pictures[index]} tr={tr} dark={dark}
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
    <a key={p.digest} href={p.url} rel="noreferrer">{p.source} · {p.license}</a>)}</small>;
}

export function Specs({ product, tr }: { product: Product; tr: boolean }) {
  const specs = product.fields?.flatMap(field => {
    const row = describe(field, tr);
    return row ? [{field, ...row}] : [];
  }) ?? [];
  const order = ["driver","enclosure","impedance","sensitivity","weight"];
  specs.sort((a,b) => order.indexOf(a.field.value.kind) - order.indexOf(b.field.value.kind));
  return <>
    <dl className={s.specs}>
      <div><dt>{tr ? "Yerleşim" : "Fit"}</dt><dd>{label("form",product.variant.form,tr)}</dd></div>
      {specs.map(({field,title,value}) => <div key={field.value.kind}>
        <dt>{title}</dt><dd>{value}<References field={field}/></dd>
      </div>)}
    </dl>
    {!specs.length && <p>{tr ? "Doğrulanmış teknik veri bulunmuyor." : "No verified specifications available."}</p>}
    <ModelSources sources={product.identitySources} tr={tr}/>
  </>;
}

export function Lowest({ item, tr }: { item: Listing; tr: boolean }) {
  const quote = item.lowestOffer;
  if (!quote || item.lowestTotal == null) return null;
  return <div className={s.quote}>
    <strong>{item.lowestTotal.toLocaleString(tr ? "tr-TR" : "en-US")} {quote.currency}</strong>
    {" · "}{label("condition", quote.condition, tr)}
    <small>{quote.url ? <a href={quote.url} rel="noreferrer">{quote.source}</a> : quote.source} · <time
      dateTime={quote.observedAt}>{new Date(quote.observedAt).toISOString().slice(0,16).replace("T"," ")} UTC</time></small>
  </div>;
}

export function Modal({ title, children, close, tr, move }: {
  title: string; children: ReactNode; close: () => void; tr: boolean; move?: (step: number) => void
}) {
  const node = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const dialog = node.current!;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({preventScroll: true});
    };
  }, []);
  return <dialog className={s.modal} ref={node} aria-label={title} onCancel={e => { e.preventDefault(); close(); }}
    onClick={event => { if (event.target === node.current) close(); }}
    onKeyDown={e => {
      if (move && canNavigate(e)) {
        e.preventDefault();
        move(e.key === "ArrowLeft" ? -1 : 1);
      }
    }}>
    <button className={s.close} type="button" onClick={close} aria-label={tr ? "Kapat" : "Close"}><Icon name="close"/></button>
    {children}
  </dialog>;
}

// A detail request has its own display deadline. Never retain the previous product while switching.
export function QuickView({ id, query, href, children, versions }: {
  id: string; query: Page; href: string; children: ReactNode;
  versions: { rightsVersion: number; publicationVersion: number }
}) {
  const { lang, market, shipTo, currency } = query;
  const tr = lang === "tr";
  const [record, setRecord] = useState<Product | null>();
  const [enter, start] = useState(true);
  useEffect(() => {
    let ready = false;
    const client = catalog(location.origin);
    const stop = watchDisplay(async signal => {
      const current = await client.product({ lang, market, shipTo, currency }, id, signal);
      if (current.rightsVersion !== versions.rightsVersion || current.publicationVersion !== versions.publicationVersion)
        throw new Error("Catalog snapshot changed");
      return { data: current.data!, remaining: displayTime(current) };
    }, (page, error) => {
      if (page) ready = true;
      setRecord(page ? page.data : error ? null : undefined);
      if (error || !ready && !page) start(false);
    });
    const timer = setTimeout(() => start(false), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 540);
    return () => { clearTimeout(timer); stop(); };
  }, [id, lang, market, shipTo, currency, versions.rightsVersion, versions.publicationVersion]);
  if (record === null) return <div className={s.empty} role="alert">
    {tr ? "Ürün bilgisi alınamadı." : "Product unavailable."}<a href={href}>{tr ? "Yeniden dene" : "Retry"}</a>
  </div>;
  if (!record || enter) return <div role="status" className={s.wave} aria-label={tr ? "Yükleniyor" : "Loading"}><Signal/></div>;
  return <div className={s.details}>
    <div className={s.stage}><Gallery product={record} tr={tr}/></div>
    <div className={s.copy}>
      <span className={s.brand}>{record.variant.brand}</span><h2>{record.variant.model}</h2>
      <Specs product={record} tr={tr}/><Lowest item={record} tr={tr}/>
      <div className={s.controls}>{children}<a className={s.primary} href={href}>
        {tr ? "Ürünü incele" : "View product"}<Icon name="expand" size={17}/></a></div>
    </div>
  </div>;
}
