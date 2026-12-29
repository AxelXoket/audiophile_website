import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icons";
import { Missing, type Card, type Cards } from "./HomeView";
import { drawingNote, isInEar, models, type Model } from "./illustrations";
import { Pending } from "./Pending";
import c from "./studio.module.css";
import u from "./landing.module.css";

// Read down the three curved bands. Adjacent models are 15 degrees apart.
const tiers = [
  ["her9","hd599","wfc710n","silva","hd820","celestee","ft13","poet"],
  ["elite","ie900","awkt1","bathys","dt","whh810","utopia","stellia"],
  ["sony","classics","hd","ch720","lcd3","azur","fa7","wp9001"]
].map(row => row.map(key => models.find(m => m.key === key)!));

const orbitModels = tiers[0].flatMap((_,i) => tiers.map(row => row[i]));
const slot = 360 / orbitModels.length;

/** The name of a press that opens the quick view, as in the catalog. */
const quick = (tr: boolean) => tr ? "Hızlı incele" : "Quick view";

export function Artwork({ model, tr, track, active, named, open }: {
  model: Model; tr: boolean; active?: boolean; named?: boolean; open?: () => void;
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
    {open && <button type="button" title={quick(tr)} onClick={open}><span className={c.heard}>{quick(tr) + " " + model.name}</span></button>}
    {!orbit && state !== "error" && <figcaption><a href={model.source} rel="noreferrer">
      {model.name}</a><small>{drawingNote(tr)}</small></figcaption>}
  </figure>;
}

/** `held` while the quick view stands over the page. What the page has to say about it stands under the name. */
export function Cylinder({ tr, held, find, show:open, children }: { tr: boolean; held: boolean; find: Cards["find"]; show: (model: Model) => void; children: ReactNode }) {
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
  const turning = useRef<Animation>(undefined);
  const [front, setFront] = useState(0);
  const [named, focusName] = useState(false);
  const [cards, file] = useState<Record<string,Card>>({});
  const pointed = orbitModels.findIndex(m => m.key === hover);
  const index = pointed >= 0 ? pointed : front;
  const model = orbitModels[index];
  const drag = useRef<{id:number;x:number;y:number;angle:number;key?:string;moved:boolean} | null>(null);
  const pressed = useRef<boolean | null>(null), tapped = useRef<string>(undefined), went = useRef(false), left = useRef<EventTarget>(null);
  const playing = auto && !reduced && visible && inView && !hover && !listing && goal === null && !held;
  // A name that keeps the focus after a press is marked once the drum stands.
  const active = pointed >= 0 || named && !playing;
  const card = active ? cards[model.key] : undefined;
  function orient(value:number) {
    turn.current = value;
    const next = ((Math.round(value/slot) % orbitModels.length) + orbitModels.length) % orbitModels.length;
    if (current.current !== next) { current.current = next; setFront(next); }
    stage.current?.style.setProperty("--turn", value+"deg");
  }
  /** Where the drum stands. While it turns by itself, only its movements know. Two runs of one of them are a turn. */
  function angle() {
    const motion = turning.current;
    // A movement that the reader has just switched off has no time.
    return motion && motion.currentTime !== null ? Number(motion.currentTime)/Number(motion.effect!.getTiming().duration)*180 : turn.current;
  }
  /** The page takes the drum over, at the place where it is. */
  function hold() {
    if (!turning.current) return;
    orient(angle());
    turning.current = undefined;
    stage.current?.removeAttribute("data-turning");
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
    stage.current!.dataset.turning = "";
    const motions = [...stage.current!.querySelectorAll("[data-art]")].flatMap(piece => piece.getAnimations().filter(motion => motion instanceof CSSAnimation));
    turning.current = motions[0];
    // A reader may have a tool that takes every movement off a page. The drum then stands.
    if (!turning.current) return;
    const half = slot/2, run = Number(turning.current.effect!.getTiming().duration), from = (turn.current % 360 + 360) % 360/180*run;
    for (const motion of motions) motion.currentTime = from;
    let next: ReturnType<typeof setTimeout>;
    // Two drawings change places in depth, and the name goes to the next one, only at a half step. Its middle stands for all of it.
    function follow() {
      if (!turning.current) return;
      const at = angle();
      orient((Math.floor(at/half) + .5)*half);
      next = setTimeout(follow,(half - at % half)/180*run + 16);
    }
    follow();
    return () => { clearTimeout(next); hold(); };
  }, [playing]);
  // Whether the drum turned before the press. It goes on from its place once the quick view is closed.
  function openCard(model:Model, turned:boolean) {
    went.current = turned;
    change(null);
    // The quick view asks for itself, and what it learns is asked for here again.
    file(({[model.key]:_,...rest}) => rest);
    open(model);
  }
  // React hears no focus that a closing window gives back. The focus of a press on the name had stopped the drum.
  useEffect(() => {
    if (held) return;
    if (document.activeElement === title.current) focusName(true);
    if (went.current) setAuto(true);
    went.current = false;
  }, [held]);
  const sought = active && !held && !card ? model : undefined;
  useEffect(() => {
    if (!sought) return;
    let gone = false;
    // Sweeping the pointer across the drum must not query every model on the way.
    const timer = setTimeout(async () => {
      const result = await find(sought);
      if (!gone) file(prev => ({...prev,[sought.key]:result}));
    }, 160);
    return () => { clearTimeout(timer); gone = true; };
  }, [sought]);
  function advance(amount:number) {
    hold();
    point(undefined);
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
    // An element that keeps the focus while the reader is in another tab or program gets it back on return. That moves nothing.
    onBlurCapture={e => { left.current = document.activeElement === e.target ? e.target : null; }}
    onFocusCapture={e => { if (left.current !== e.target) setAuto(false); left.current = null; }}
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
          // It went on turning under the resting hand.
          hold();
          d.angle = turn.current;
          point(undefined);
          setAuto(false);
        }
        orient(d.angle+dx*142/e.currentTarget.clientWidth);
      }}
      onPointerUp={e => {
        const d = drag.current;
        if (d?.id === e.pointerId) tapped.current = d.moved ? undefined : d.key;
      }}
      // The click ends the press. A window that opened before it would take it for a press beside the window, which closes it.
      onClick={() => {
        const model = orbitModels.find(m => m.key === tapped.current);
        tapped.current = undefined;
        if (model) openCard(model,auto);
      }}
      onLostPointerCapture={() => {drag.current = null;}} onPointerCancel={() => {drag.current = null;}}>
      <span className={u.coils}/>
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
          title={quick(tr)} onPointerDown={() => { pressed.current = auto; }} onPointerCancel={() => {pressed.current=null;}}
          onClick={e => { openCard(model, e.detail ? pressed.current ?? auto : auto); pressed.current=null; }}>
          <span className={u.modelName} key={model.key}><small lang="en">{model.brand}</small> {model.model}
            {model.option && <small> {model.option}</small>}<Icon name="expand" size={18}/></span>
        </button>
        <div className={u.note}>
          {typeof card === "string" && <Missing card={card} model={model} tr={tr} retry={() => { title.current?.focus(); openCard(model,false); }}/>}
          {children}
        </div>
      </div>
      <div className={u.buttons}>
        {!reduced && <button type="button" aria-label={auto ? (tr ? "Dönüşü durdur" : "Pause rotation") : (tr ? "Dönüşü başlat" : "Play rotation")}
          onPointerDown={() => { pressed.current = auto; }} onPointerCancel={() => {pressed.current=null;}}
          onClick={e => {change(null);point(undefined);setAuto(!(e.detail ? pressed.current ?? auto : auto));pressed.current=null;}}>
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
        <summary>{drawingNote(tr)}</summary>
        <div>{orbitModels.map(m => <a key={m.key} href={m.source} rel="noreferrer">{m.name}
          {loaded[m.key] === "error" && (tr ? " (görsel yok)" : " (unavailable)")}</a>)}</div>
      </details>
    </div>
  </section>;
}
