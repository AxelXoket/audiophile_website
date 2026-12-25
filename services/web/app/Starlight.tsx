import { useEffect, useRef, useState } from "react";
import susvara from "./assets/collection/susvara-unveiled/hero.png";
import { Pending } from "./Pending";
import f from "./starlight.module.css";

import elite from "./assets/sky/elite/hero.png";
import sennheiser from "./assets/sky/hd660s2/hero.png";
import stellia from "./assets/sky/stellia/hero.png";
import lcd from "./assets/sky/lcd3/hero.png";

const collection = [
  { src: susvara, brand: "HiFiMAN", model: "SUSVARA UNVEILED", source: "https://eu.hifiman.com/products/susvara-unveiled" },
  { src: elite, brand: "Meze Audio", model: "Elite", source: "https://mezeaudio.com/pages/elite" },
  { src: sennheiser, brand: "Sennheiser", model: "HD 660S2", source: "https://uk.sennheiser-hearing.com/collections/all-products/products/hd-660s2" },
  { src: stellia, brand: "Focal", model: "Stellia", source: "https://www.focal.com/products/stellia" },
  { src: lcd, brand: "Audeze", model: "LCD-3", source: "https://www.audeze.com/products/lcd-3" }
];
const period = 15_000;

// Prepaint two matching periods. Only the compositor moves them while visible.
function paint(canvas: HTMLCanvasElement, depth: number) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width / 2, h = canvas.height;
  const style = getComputedStyle(canvas);
  const copper = style.getPropertyValue("--wave").trim();
  const blue = style.getPropertyValue("--wave-hi").trim();
  const crest = Number(style.getPropertyValue("--amplitude"));
  const tau = 2 * Math.PI;
  let seed = 1309 + 417 * depth;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const wave = (p: number) => Math.sin(4*p) + .43*Math.sin(7*p + .9) +
    .24*Math.sin(13*p - .7) + .08*Math.sin(21*p);
  const intensity = (p: number) => .24 + .76 * Math.abs(Math.sin(2*p) + .48*Math.sin(5*p) + .27*Math.sin(11*p));
  const mid = (p: number) => .5 + crest * wave(p + .04*depth) + .05 * Math.sin(p + depth);
  const color = (p: number) => Math.sin(p*2 + .7) > .1 ? copper : blue;
  ctx.clearRect(0,0,w*2,h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0,0,w,h);
  ctx.clip();
  const glow = (x: number,y: number,r: number,tint: string,alpha: number) => {
    ctx.globalAlpha = alpha;
    for (const left of [x, x - w, x + w]) {
      if (left < -r || left > w + r) continue;
      const g = ctx.createRadialGradient(left,y,0,left,y,r);
      g.addColorStop(0,tint);
      g.addColorStop(.38,tint+"76");
      g.addColorStop(1,tint+"00");
      ctx.fillStyle = g;
      ctx.fillRect(left-r,y-r,2*r,2*r);
    }
  };
  if (depth === 0) {
    for (let i=0; i<670; i++) {
      const x = random()*w, p = tau*x/w;
      const radius = h * (.035 + random()**2 * .21);
      glow(x,h*(mid(p) + (random()-.5)*intensity(p)*.29),radius,color(p),.013 + .033*random());
    }
  } else if (depth === 1) {
    const tint = ctx.createLinearGradient(0,0,w,0);
    for (let i=0; i<5; i++) tint.addColorStop(i/4,i%2 ? blue : copper);
    ctx.strokeStyle = tint;
    ctx.lineCap = "round";
    for (let i=0; i<91; i++) {
      const p = tau*i/91, x = i*w/91, y = h*mid(p);
      const amplitude = h*(.025+.133*intensity(p));
      ctx.globalAlpha = .115;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(x,y-amplitude);
      ctx.lineTo(x,y+amplitude);
      ctx.stroke();
    }
    for (let i=-28; i<=28; i++) {
      ctx.beginPath();
      ctx.globalAlpha = i===0 ? .85 : .115-.0025*Math.abs(i);
      ctx.lineWidth = i===0 ? 3.3 : 1.1;
      for (let x=0; x<=w; x+=2) {
        const p = tau*x/w;
        const y = mid(p+i*.006) + .0025*i*Math.cos(3*p + i*.06);
        ctx.lineTo(x,h*y);
      }
      ctx.stroke();
    }
  }
  const count = [7400,2100,370][depth];
  for (let i=0; i<count; i++) {
    const x = random()*w, p = tau*x/w;
    const y = h*(mid(p)+(random()+random()+random()-1.5)*(.072+.135*intensity(p)));
    const r = .35 + random()**5 * (depth===2 ? 3.2 : 1.95);
    const tint = i%5 ? color(p) : (depth===2 ? "#fff2d7" : blue);
    if (r>2) glow(x,y,r*5,tint,.48);
    ctx.fillStyle = tint;
    ctx.globalAlpha = .21 + random()*.73;
    ctx.beginPath();
    ctx.arc(x,y,r,0,tau);
    ctx.fill();
    if (r>3.1) {
      ctx.fillRect(x-1,y-3*r,2,6*r);
      ctx.fillRect(x-3*r,y-1,6*r,2);
    }
  }
  ctx.restore();
  ctx.drawImage(canvas,0,0,w,h,w,0,w,h);
}

// Keep only display preferences and elapsed time across session rechecks.
export function usePlayback() {
  const [auto, setAuto] = useState(true);
  const clock = useRef({ index: 0, elapsed: 0 });
  return { auto, setAuto, clock };
}
export type Playback = ReturnType<typeof usePlayback>;

export function Starlight({tr, ready, playback}: {tr: boolean; ready: boolean; playback: Playback}) {
  const frame = useRef<HTMLElement>(null);
  const { auto, setAuto, clock } = playback;
  const [index, select] = useState(() => clock.current.index);
  const [pointing, point] = useState(false);
  const [focused, focus] = useState(false);
  const [state, setState] = useState<"pending"|"ready"|"error">("pending");
  const [reduced, reduce] = useState(false);
  const [visible, show] = useState(false);
  const [inView, enter] = useState(false);
  const [due, advance] = useState(false);
  const [loaded, decoded] = useState<number>();
  const [failures, exclude] = useState<number[]>([]);
  const current = collection[index];
  const available = collection.map((_, n) => (n + index + 1) % collection.length)
    .filter(n => n !== index && !failures.includes(n));
  const next = available[0] as number | undefined;
  const playing = ready && auto && !focused && !pointing && !reduced && inView && visible && state === "ready";

  useEffect(() => {
    const node = frame.current!;
    const draw = () => node.querySelectorAll<HTMLCanvasElement>("[data-depth]").forEach(paint);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    draw();
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const preference = () => {
      reduce(media.matches);
      if (media.matches) setAuto(false);
    };
    const visibility = () => show(!document.hidden);
    const observer = window.IntersectionObserver &&
      new IntersectionObserver(rows => enter(rows[rows.length - 1].isIntersecting));
    if (observer) observer.observe(node); else enter(true);
    visibility();
    preference();
    document.addEventListener("visibilitychange", visibility);
    media.addEventListener("change", preference);
    return () => {
      theme.disconnect();
      observer?.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      media.removeEventListener("change", preference);
    };
  }, [setAuto]);

  // A stalled or failed download can never displace a visible model.
  useEffect(() => {
    if (!playing || due || next === undefined) return;
    const start = performance.now();
    const timer = window.setTimeout(() => advance(true), Math.max(0, period - clock.current.elapsed));
    return () => {
      clearTimeout(timer);
      clock.current.elapsed += performance.now() - start;
    };
  }, [playing, due, next, clock]);

  useEffect(() => {
    if (!playing || !due || next === undefined || loaded !== next) return;
    clock.current = { index: next, elapsed: 0 };
    select(next);
    decoded(undefined);
    advance(false);
  }, [playing, due, loaded, index, next, clock]);

  // Do not strand the cycle on an unavailable preview.
  useEffect(() => {
    if (!playing || !due || next === undefined || loaded === next) return;
    const timer = window.setTimeout(() => exclude(list => [...list, next]), 5_000);
    return () => clearTimeout(timer);
  }, [playing, due, next, loaded]);

  function failed(n: number) {
    exclude(list => list.includes(n) ? list : [...list, n]);
    if (n !== index) return;
    if (next === undefined) setState("error");
    else {
      clock.current = { index: next, elapsed: 0 };
      setState(loaded === next ? "ready" : "pending");
      decoded(undefined);
      advance(false);
      select(next);
    }
  }

  const locked = !ready || reduced || state !== "ready";
  const action = state === "pending" ? (tr ? "Görsel bekleniyor" : "Waiting for illustration")
    : state === "error" ? (tr ? "Hareket kullanılamıyor" : "Motion unavailable")
    : reduced ? (tr ? "Hareket azaltma açık" : "Reduced motion enabled")
    : !ready ? (tr ? "Hareket duraklatıldı" : "Motion paused")
    : auto ? (tr ? "Işığı ve kulaklık geçişlerini durdur" : "Pause light and headphones")
    : (tr ? "Işığı ve kulaklık geçişlerini başlat" : "Play light and headphones");
  const name = current.brand + " " + current.model;
  return <figure ref={frame} className={f.feature} data-sky={playing ? "moving" : "still"}
    data-image={state} data-model={name}>
    <div className={f.space} data-nebula="" aria-hidden="true">
      <div className={f.stream}>
        {[0,1,2].map(layer => <canvas key={layer} data-depth={layer} width="2800" height="600"/>)}
      </div>
    </div>
    {/* Suppress faint matte residue without changing the opaque headphone. */}
    <svg width="0" height="0" className={f.defs} aria-hidden="true" focusable="false">
      <defs>
        <filter id="remove-matte" colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncA type="table" tableValues="0 0 0.25 0.375 0.5 0.625 0.75 0.875 1"/>
          </feComponentTransfer>
        </filter>
      </defs>
    </svg>
    <div className={f.art} data-portrait="">
      {collection.map((product, n) => {
        const front = n === index;
        if (failures.includes(n) || !(front || (n === next && (playing || loaded === n)))) return null;
        return <img key={product.model} src={product.src} alt={front ? name : ""} aria-hidden={!front}
          width={1254} height={1254} decoding="async" draggable={false}
          data-layer={front && state === "ready" ? "current" : "queued"}
          onError={() => failed(n)}
          onLoad={event => {
            const image = event.currentTarget;
            image.decode().then(() => {
              if (!image.isConnected) return;
              if (n === clock.current.index) setState("ready");
              else decoded(n);
            }, () => { if (image.isConnected) failed(n); });
          }}/>;
      })}
      {state === "pending" && <Pending tr={tr} compact/>}
      {state === "error" && <span role="status">{tr ? "Görsel yüklenemedi." : "Illustration unavailable."}</span>}
    </div>
    <figcaption>
      <div className={f.credit}>
        <a onPointerEnter={e => { if (e.pointerType === "mouse") point(true); }} onPointerLeave={() => point(false)}
          onFocus={() => focus(true)} onBlur={() => focus(false)}
          href={current.source} aria-label={name} rel="noreferrer" target="_blank">
          <span lang="en">{current.brand}</span>
          <strong>{current.model}<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3 13L13 3M4 3H13V12"/></svg></strong>
        </a>
        <small>{state === "ready" ? (tr ? "Temsili görsel · Yapay zekâ" : "AI illustration")
          : tr ? "Üretici sayfası" : "Manufacturer page"}</small>
      </div>
      <div className={f.transport}>
        <div className={f.track} aria-hidden="true">
          {collection.map((item, n) => <span key={item.model} data-current={index === n}/>)}
        </div>
        <button type="button" aria-label={action} title={action} aria-disabled={locked}
          onClick={() => { if (!locked) setAuto(value => !value); }}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 18 18" fill="currentColor">
            <path d={locked || auto ? "M4 2H7V16H4ZM11 2H14V16H11Z" : "M4 2L16 9L4 16Z"}/>
          </svg>
        </button>
      </div>
    </figcaption>
  </figure>;
}
