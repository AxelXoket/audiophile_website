import { useId, useLayoutEffect, useRef } from "react";

const peaks = 91;
const still = .65;
const unit = 460;
const height = 142;

function traceY(x:number, phase:number) {
  const env = Math.sin(x*Math.PI)**1.85;
  const primary = Math.sin(30*x-5.8*phase)+.43*Math.sin(50*x+3.1*phase);
  const partials = .24*Math.sin(89*x-7.3*phase)+.08*Math.sin(140*x+9*phase);
  return .5+.161*env*(primary+partials);
}

function amplitude(i:number, x:number, t:number, h:number) {
  const shape = Math.abs(Math.sin(17*x - t*4) + .48*Math.sin(33*x + t*6.4) + .27*Math.sin(69*x - t*9) + .13*Math.sin(i*3.7+t*18));
  return 1 + (h*.027 + shape*h*.21) * Math.sin(Math.PI*x)**1.52;
}

function weightAt(x:number) {
  return .7 + .55 * Math.sin(Math.PI*x);
}

// Prepare the reduced-motion frame once. It stays visible until the canvas has painted.
function path(lag:number) {
  return Array.from({length:unit+1},(_,i) =>
    (i ? "L" : "M")+i+" "+(height*traceY(i/unit,still-lag)).toFixed(2)).join("");
}

const resting = <>
  <path d={`M0 ${height/2}H${unit}`} opacity=".32" strokeWidth=".7"/>
  <path d={path(.13)} opacity=".25" strokeWidth=".95"/>
  <path d={path(0)} strokeWidth="1.65"/>
  <g strokeLinecap="round" opacity=".78">
    {Array.from({length:peaks},(_,i) => {
      const x = (i+1)/(peaks+1);
      const h = amplitude(i,x,still,height);
      return <path key={i} d={`M${(x*unit).toFixed(2)} ${(height/2-h).toFixed(2)}V${(height/2+h).toFixed(2)}`}
        strokeWidth={weightAt(x).toFixed(2)}/>;
    })}
  </g>
</>;

/** The two colours of the wave as the styles give them to an element. Null when the styles are missing: a canvas
 * refuses an empty colour. */
export function waveColors(node: Element) {
  const style = getComputedStyle(node);
  const edge = style.getPropertyValue("--wave").trim(), crest = style.getPropertyValue("--wave-hi").trim();
  return edge && crest ? [edge, crest] as const : null;
}

export function Signal() {
  const gradient = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const node = canvas.current!;
    const ctx = node.getContext("2d");
    if (!ctx) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0, last = 0, elapsed = 0;
    const levels = new Float32Array(peaks);
    function render(now: number) {
      const colors = waveColors(node);
      const dt = last ? Math.min(42,now-last) : 16;
      last = now;
      elapsed += dt;
      const t = motion.matches ? still : elapsed / 1000;
      const scale = Math.min(4, Math.max(2, devicePixelRatio || 1));
      const width = node.clientWidth;
      const height = node.clientHeight;
      // Without a size or its colours the canvas stays empty and the still drawing shows.
      if (!width || !height || !colors) {
        delete node.dataset.painted;
        return;
      }
      if (node.width !== Math.round(width * scale) || node.height !== Math.round(height * scale)) {
        node.width = Math.round(width * scale);
        node.height = Math.round(height * scale);
      }
      const c = ctx!;
      c.setTransform(scale, 0, 0, scale, 0, 0);
      c.clearRect(0, 0, width, height);
      const ink = c.createLinearGradient(0, 0, width, 0);
      ink.addColorStop(0, colors[0]);
      ink.addColorStop(.5, colors[1]);
      ink.addColorStop(1, colors[0]);
      c.strokeStyle = ink;
      c.lineWidth = .7;
      c.globalAlpha = .32;
      c.beginPath();
      c.moveTo(0,height/2);
      c.lineTo(width,height/2);
      c.stroke();
      // Continuous traces overlay a bank of 91 peak envelopes.
      function trace(lag:number, opacity:number, weight:number) {
        const phase = t-lag;
        c.globalAlpha = opacity;
        c.lineWidth = weight;
        c.beginPath();
        for (let j=0;j<=width;j++) {
          const y=height*traceY(j/width,phase);
          if (j === 0) c.moveTo(j,y);
          else c.lineTo(j,y);
        }
        c.stroke();
      }
      trace(.13,.25,.95);
      trace(0,1,1.65);
      c.lineCap = "round";
      for (let i = 0; i < levels.length; i++) {
        const x = (i + 1) / (levels.length + 1);
        const target = amplitude(i,x,t,height);
        const old = levels[i];
        const next = motion.matches ? target : old + (target-old) * (1-Math.exp(-dt/(target > old ? 22 : 129)));
        levels[i] = next;
        const line = (h: number) => {
          c.beginPath();
          c.moveTo(width*x, height/2 - h);
          c.lineTo(width*x, height/2 + h);
          c.stroke();
        };
        c.lineWidth = weightAt(x);
        c.globalAlpha = .78;
        line(next);
      }
      if (!node.hasAttribute("data-painted")) node.dataset.painted = "";
      if (!motion.matches && !document.hidden) frame = requestAnimationFrame(render);
    }
    const sync = () => {
      cancelAnimationFrame(frame);
      last = 0;
      if (!document.hidden) render(performance.now());
    };
    const resize = new ResizeObserver(sync);
    resize.observe(node);
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
    };
  }, []);
  return <span data-signal="" aria-hidden="true">
    <canvas aria-hidden="true" ref={canvas}/>
    <svg viewBox={`0 0 ${unit} ${height}`} preserveAspectRatio="none" fill="none" stroke={`url(#${gradient})`}>
      <defs><linearGradient id={gradient} x2={unit} gradientUnits="userSpaceOnUse">
        <stop stopColor="var(--wave)"/>
        <stop offset=".5" stopColor="var(--wave-hi)"/>
        <stop offset="1" stopColor="var(--wave)"/>
      </linearGradient></defs>
      {resting}
    </svg>
  </span>;
}
