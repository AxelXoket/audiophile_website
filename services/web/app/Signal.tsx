import { useLayoutEffect, useRef } from "react";

export function Signal() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const node = canvas.current!;
    const ctx = node.getContext("2d");
    if (!ctx) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0, last = 0, elapsed = 0;
    const levels = new Float32Array(91);
    function render(now: number) {
      const profile = getComputedStyle(node);
      const dt = last ? Math.min(42,now-last) : 16;
      last = now;
      elapsed += dt;
      const t = motion.matches ? .65 : elapsed / 1000;
      const scale = Math.min(4, Math.max(2, devicePixelRatio || 1));
      const width = node.clientWidth;
      const height = node.clientHeight;
      if (node.width !== Math.round(width * scale) || node.height !== Math.round(height * scale)) {
        node.width = Math.round(width * scale);
        node.height = Math.round(height * scale);
      }
      const c = ctx!;
      c.setTransform(scale, 0, 0, scale, 0, 0);
      c.clearRect(0, 0, width, height);
      const ink = c.createLinearGradient(0, 0, width, 0);
      const edge = profile.getPropertyValue("--wave").trim();
      ink.addColorStop(0, edge);
      ink.addColorStop(.5, profile.getPropertyValue("--wave-hi").trim());
      ink.addColorStop(1, edge);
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
          const x=j/width, env=Math.sin(x*Math.PI)**1.85;
          const primary=Math.sin(30*x-5.8*phase)+.43*Math.sin(50*x+3.1*phase);
          const partials=.24*Math.sin(89*x-7.3*phase)+.08*Math.sin(140*x+9*phase);
          const y=height*(.5+.161*env*(primary+partials));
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
        const shape = Math.abs(Math.sin(17*x - t*4) + .48*Math.sin(33*x + t*6.4) + .27*Math.sin(69*x - t*9) + .13*Math.sin(i*3.7+t*18));
        const amplitude = 1 + (height*.027 + shape*height*.21) * Math.sin(Math.PI*x)**1.52;
        const old = levels[i];
        const next = motion.matches ? amplitude : old + (amplitude-old) * (1-Math.exp(-dt/(amplitude > old ? 22 : 129)));
        levels[i] = next;
        const line = (h: number) => {
          c.beginPath();
          c.moveTo(width*x, height/2 - h);
          c.lineTo(width*x, height/2 + h);
          c.stroke();
        };
        c.lineWidth = .7 + .55 * Math.sin(Math.PI*x);
        c.globalAlpha = .78;
        line(next);
      }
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
  return <canvas aria-hidden="true" ref={canvas} />;
}
