import { useCallback, useEffect, useRef, useState } from "react";
import { catalog, type Page } from "./catalog";
import { findCard } from "./catalogDesign";
import { Icon } from "./Icons";
import { isInEar, models, type Model } from "./illustrations";
import { Pending } from "./Pending";
import { useDeparture } from "./Studio";
import u from "./landing.module.css";

type Card = { href: string } | "absent" | "failed";
// Read down the three curved bands. Adjacent models are 15 degrees apart.
const tiers = [
  ["her9","hd599","wfc710n","silva","hd820","celestee","ft13","poet"],
  ["elite","ie900","awkt1","bathys","dt","whh810","utopia","stellia"],
  ["sony","classics","hd","ch720","lcd3","azur","fa7","wp9001"]
].map(row => row.map(key => models.find(m => m.key === key)!));

const orbitModels = tiers[0].flatMap((_,i) => tiers.map(row => row[i]));
const slot = 360 / orbitModels.length;

function Airflow() {
  return <svg className={u.coils} viewBox="0 0 1000 860" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="stream" x1="0" x2="1">
        <stop stopColor="currentColor" stopOpacity=".12"/>
        <stop offset=".28" stopColor="currentColor"/>
        <stop offset=".67" stopColor="currentColor" stopOpacity=".52"/>
        <stop offset="1" stopColor="currentColor" stopOpacity=".15"/>
      </linearGradient>
    </defs>
    <g stroke="url(#stream)">
      {[0,1,2,3,4,5,6,7].map(i=><path key={i} strokeWidth={i===3?2:.85} opacity={i===3 ? .82:.43}
        d={`M${58+i*4} ${215-i*9} C-12 -15 997 5 934 ${148+i*7}
          S${200-i*6} ${290+i*7} ${215-i*5} ${453+i*6}
          S926 ${566-i*5} ${937-i*3} ${676-i*6}
          S110 923 58 ${727+i*6}`}/>)}
      {[0,1,2,3,4,5].map(i=><path key={i} strokeDasharray={i===3?"2 6":undefined} opacity={i===3 ? .78:.35}
        d={`M${937-i*4} ${135-i*7} C1090 361 2 409 53 ${176+i*6}
          C85 ${53-i*5} 795 ${288+i*12} ${785+i*4} ${414+i*4}
          S42 ${609-i*8} ${61+i*4} ${734-i*4}
          S966 784 941 ${660-i*6}`}/>)}
    </g>
    <g stroke="currentColor" opacity=".55">
      <ellipse cx="500" cy="169" rx="437" ry="106" transform="rotate(-7 500 169)" strokeDasharray="1 7" strokeWidth="2"/>
      <ellipse cx="500" cy="689" rx="437" ry="106" transform="rotate(-7 500 689)" strokeDasharray="1 7" strokeWidth="2"/>
    </g>
  </svg>;
}

export function Artwork({ model, tr, track, active, named }: {
  model: Model; tr: boolean; active?: boolean; named?: boolean;
  track?: (key:string, state:"ready" | "error") => void;
}) {
  const orbit = !!track;
  const [state, set] = useState<"pending" | "error" | "ready">("pending");
  useEffect(() => {
    if (state !== "pending") track?.(model.key,state);
  }, [track,state,model.key]);
  const [near, setNear] = useState(orbit);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (near) return;
    if (!window.IntersectionObserver) { setNear(true); return; }
    const view = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { setNear(true); view.disconnect(); }
    }, {rootMargin:"0px"});
    view.observe(box.current!);
    return () => view.disconnect();
  }, [near]);
  return <figure ref={box} data-art={model.key} data-pair={orbit && isInEar(model.key) || undefined} data-state={state} data-active={active || undefined} data-named={named || undefined}
    className={orbit ? u.piece : u.print}>
    {near && <img src={model.src} alt={model.name} draggable={false} decoding="async"
      width={orbit ? 384 : 704} height={orbit ? 384 : 704}
      ref={el => { if (el?.complete) set(el.naturalWidth ? "ready" : "error"); }}
      onLoad={() => set("ready")} onError={() => set("error")}/>}
    {state === "error" && <span className={u.missing}>
      <svg viewBox="0 0 32 32" width="32" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M6 3H26Q29 3 29 6V24M26 29H6Q3 29 3 26V7M4 22L12 14M18 20L22 16L28 22M2 2L30 30"/>
        <circle cx="21" cy="10" r="2"/>
      </svg>{!orbit && (tr ? "Görsel yüklenemedi." : "Illustration unavailable.")}</span>}
    {!orbit && state === "pending" && near && <Pending compact tr={tr}/>}
    {!orbit && state !== "error" && <figcaption><a href={model.source} rel="noreferrer">
      {model.name}</a><small>{tr ? "Temsili görsel · Yapay zekâ" : "AI illustration"}</small></figcaption>}
  </figure>;
}

export function Cylinder({ page }: { page: Page }) {
  const { lang, market, shipTo, currency } = page;
  const tr = lang === "tr";
  const stage = useRef<HTMLDivElement>(null), title = useRef<HTMLButtonElement>(null);
  const [auto, setAuto] = useState(true);
  const [reduced, reduce] = useState(false);
  const [inView, show] = useState(false);
  const [visible, tab] = useState(false);
  const [hover, point] = useState<string>();
  const [listing, setListing] = useState(false);
  const [goal, change] = useState<number | null>(null);
  const [loaded, record] = useState<Record<string,"ready" | "error">>({});
  const track = useCallback((key:string,state:"ready" | "error") => {
    record(prev => prev[key] === state ? prev : {...prev,[key]:state});
  }, []);
  const loading = Object.keys(loaded).length < orbitModels.length;
  const turn = useRef(0);
  const current = useRef(0);
  const [front, setFront] = useState(0);
  const [chosen, choose] = useState<string>();
  const [opening, open] = useState(false);
  const [named, focusName] = useState(false);
  const [cards, file] = useState<Record<string,Card>>({});
  const [leaving, leave] = useDeparture();
  const picked = opening ? chosen : hover ?? chosen;
  const pointed = orbitModels.findIndex(m => m.key === picked);
  const index = pointed >= 0 ? pointed : front;
  const model = orbitModels[index];
  const active = pointed >= 0 || named;
  const card = active ? cards[model.key] : undefined;
  const drag = useRef<{id:number;x:number;y:number;angle:number;key?:string;moved:boolean} | null>(null);
  const pressed = useRef<boolean | null>(null);
  const playing = auto && !reduced && visible && inView && !picked && !listing && goal === null;
  function orient(value:number) {
    turn.current = value;
    const next = ((Math.round(value/slot) % orbitModels.length) + orbitModels.length) % orbitModels.length;
    if (current.current !== next) { current.current = next; setFront(next); }
    stage.current?.style.setProperty("--turn", value+"deg");
  }
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    function preference() { reduce(media.matches); if (media.matches) setAuto(false); }
    function visibility() { tab(!document.hidden); }
    preference(); visibility();
    media.addEventListener("change", preference);
    document.addEventListener("visibilitychange", visibility);
    const view = window.IntersectionObserver && new IntersectionObserver(rows => show(rows[rows.length-1].isIntersecting));
    if (view) view.observe(stage.current!); else show(true);
    return () => {
      view?.disconnect();
      media.removeEventListener("change", preference);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  useEffect(() => {
    if (!playing) return;
    let frame = 0, last = 0;
    function tick(now:number) {
      if (last && !document.hidden) orient(turn.current + Math.min(now-last,64)*360/186000);
      last = now;
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  function release() {
    point(undefined);
    choose(undefined);
    open(false);
  }
  // Ask again on every press. A card can be withdrawn while this page stays open.
  function openCard(key:string) {
    setAuto(false);
    change(null);
    choose(key);
    open(true);
    file(({[key]:_,...rest}) => rest);
  }
  const sought = active && !card ? model : undefined;
  useEffect(() => {
    if (!sought) return;
    const request = new AbortController();
    // Sweeping the pointer across the drum must not query every model on the way.
    const timer = setTimeout(async () => {
      let result: Card;
      try {
        const href = await findCard(catalog(location.origin), {lang,market,shipTo,currency}, sought, request.signal);
        result = href ? {href} : "absent";
      } catch { result = "failed"; }
      if (!request.signal.aborted) file(prev => ({...prev,[sought.key]:result}));
    }, opening ? 0 : 160);
    return () => { clearTimeout(timer); request.abort(); };
  }, [sought,opening,lang,market,shipTo,currency]);
  useEffect(() => {
    if (!opening || !card) return;
    open(false);
    if (typeof card === "object") { leave(); location.assign(card.href); }
  }, [opening,card]);
  function advance(amount:number) {
    release();
    setAuto(false);
    change(pending => (pending ?? turn.current) + amount*slot);
  }
  useEffect(() => {
    if (goal === null || !visible || !inView) return;
    const start = performance.now(), from = turn.current, target = goal;
    if (reduced) { orient(target); change(null); return; }
    let id = 0;
    function glide(now:number) {
      const t = Math.min(1, Math.max(0,(now-start)/570));
      orient(from + (target-from)*(1-(1-t)**3));
      if (t < 1) id = requestAnimationFrame(glide); else change(null);
    }
    id = requestAnimationFrame(glide);
    return () => cancelAnimationFrame(id);
  }, [goal,reduced,visible,inView]);
  return <section className={u.instrument} data-running={playing} aria-label={tr ? "Dönen kulaklık seçkisi" : "Rotating headphone selection"}
    onFocusCapture={() => setAuto(false)}
    onKeyDown={e => {
      if (e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.target instanceof HTMLAnchorElement) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        // The note belongs to the model that is about to leave.
        if (title.current?.parentElement?.contains(e.target as Node)) title.current.focus();
        advance(e.key === "ArrowRight" ? 1 : -1);
      }
    }}>
    <div ref={stage} className={u.drum} data-cylinder="" aria-hidden="true"
      onPointerOver={e => {
        if (e.pointerType === "mouse" && !drag.current && e.target instanceof Element) {
          point(e.target.closest<HTMLElement>("[data-art]")?.dataset.art);
        }
      }}
      onPointerLeave={() => { if (!drag.current) point(undefined); }}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        change(null);
        drag.current = {id:e.pointerId,x:e.clientX,y:e.clientY,angle:turn.current,moved:false,
          key:e.target instanceof Element ? e.target.closest<HTMLElement>("[data-art]")?.dataset.art : undefined};
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (!d || e.pointerId !== d.id) return;
        const dx = e.clientX - d.x, dy = e.clientY - d.y;
        // A finger drifts more than a mouse during a tap.
        const slack = e.pointerType === "touch" ? 9 : 5;
        if (!d.moved) {
          if (Math.max(Math.abs(dx),Math.abs(dy)) <= slack) return;
          if (Math.abs(dy) > Math.abs(dx)) { drag.current = null; return; }
          d.moved = true;
          release();
          setAuto(false);
        }
        orient(d.angle+dx*142/e.currentTarget.clientWidth);
      }}
      onPointerUp={e => {
        const d = drag.current;
        if (d?.id === e.pointerId && !d.moved && d.key) openCard(d.key);
      }}
      onLostPointerCapture={() => {drag.current = null;}} onPointerCancel={() => {drag.current = null;}}>
      <Airflow/>
      {tiers.map((row,index) => <div key={index} data-tier={index} className={u.row}>
        {row.map(item => <Artwork key={item.key} model={item} tr={tr} track={track} active={active && item === model} named={item === model}/>)}
      </div>)}
    </div>
    {loading ? <div className={u.progress}><Pending compact tr={tr}/></div> :
      orbitModels.every(m => loaded[m.key] === "error") && <span role="status" className={u.progress}>
        {tr ? "Görseller yüklenemedi." : "Illustrations unavailable."}</span>}
    <div className={u.panel}>
      <div className={u.identify} data-model={model.key} aria-live={playing ? "off" : "polite"}
        onFocus={() => focusName(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) focusName(false); }}>
        <span className={u.counter}><b>{String(index+1).padStart(2,"0")}</b><i/> {orbitModels.length}</span>
        <button ref={title} type="button" className={u.name} data-card={typeof card === "object" ? "ready" : card}
          title={tr ? "Katalog kartını aç" : "Open catalog card"}
          onClick={() => openCard(model.key)}>
          <span className={u.modelName} key={model.key}><small lang="en">{model.brand}</small> {model.model}
            {model.option && <small> {model.option}</small>}<Icon name="arrow" size={18}/></span>
        </button>
        <div className={u.note}>
          {opening || leaving ? <Pending compact tr={tr}/> :
            card === "absent" ? <><span>{tr ? "Katalogda henüz yok." : "Not in the catalog yet."}</span>
              <a href={model.source} rel="noreferrer">{tr ? "Üretici sayfası" : "Manufacturer page"}</a></> :
            card === "failed" && <><span>{tr ? "Kataloğa ulaşılamadı." : "Catalog unavailable."}</span>
              <button type="button" onClick={() => { title.current?.focus(); openCard(model.key); }}>{tr ? "Yeniden dene" : "Try again"}</button></>}
        </div>
      </div>
      <div className={u.buttons}>
        {!reduced && <button type="button" aria-label={auto ? (tr ? "Dönüşü durdur" : "Pause rotation") : (tr ? "Dönüşü başlat" : "Play rotation")}
          onPointerDown={() => { pressed.current = auto; }} onPointerCancel={() => {pressed.current=null;}}
          onClick={e => {change(null);release();setAuto(!(e.detail ? pressed.current ?? auto : auto));pressed.current=null;}}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d={auto ? "M4 2H6.6V14H4ZM9.4 2H12V14H9.4Z" : "M4 2L14 8L4 14Z"}/></svg>
        </button>}
        {[-1,1].map(dir => <button key={dir} type="button" onClick={() => advance(dir)}
          aria-label={dir<0 ? (tr ? "Sola çevir" : "Turn left") : (tr ? "Sağa çevir" : "Turn right")}>
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M2 9H16M10 3L16 9L10 15" transform={dir < 0 ? "rotate(180 9 9)" : ""}/>
          </svg>
        </button>)}
      </div>
      <details className={u.sources} onToggle={event => {setListing(event.currentTarget.open); if(event.currentTarget.open) setAuto(false);}}>
        <summary>{tr ? "Temsili görsel · Yapay zekâ" : "AI illustration"}</summary>
        <div>{orbitModels.map(m => <a key={m.key} href={m.source} rel="noreferrer">{m.name}
          {loaded[m.key] === "error" && (tr ? " (görsel yok)" : " (unavailable)")}</a>)}</div>
      </details>
    </div>
  </section>;
}
