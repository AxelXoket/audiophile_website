import media from "./media.module.css";
import { Signal } from "./Signal";
import type { components } from "./catalog.generated";
import { useEffect, useRef, useState } from "react";
import { frame, frameSize, type ImageRecord } from "./frame";
import { drawingNote, drawingOf } from "./illustrations";
import { LocalTime } from "./Reading";

export function ModelSources({sources, tr = false}: {tr?: boolean; sources?: (Pick<NonNullable<components["schemas"]["Product"]["identitySources"]>[number],"source" | "manufacturer" | "url" | "checkedAt"> & { about?: string })[]}) {
  // These sources are store feeds. Without one the line stays away: the description below names the maker's page itself.
  if (!sources?.length) return null;
  return <small>{sources.map(item => <span key={item.url ?? item.source}>
    {item.manufacturer ? (tr ? "Üretici" : "Manufacturer") : (tr ? "Kaynak" : "Source")}{" "}
    {item.url ? <a href={item.url} rel="noreferrer">{item.source}</a> : item.source}
    {" "}<LocalTime day value={item.checkedAt} tr={tr}/>{item.about && " · " + item.about}
  </span>)}</small>;
}

type PhotoProps = {
  photo: ImageRecord; model: string; compare?: boolean; tr?: boolean; dark?: boolean
  /** The page has not started. Only the place of the photograph stands. */
  waits?: boolean;
};

/** The place of a photograph that a model does not have. With `id` it holds the drawing of exactly that variant, where one exists. */
export function NoPhoto({ tr, unavailable = false, id }: { tr: boolean; unavailable?: boolean; id?: string }) {
  const label = tr ? "Görsel yok" : "No image", art = id ? drawingOf(id) : undefined;
  // The name of the model stands beside the drawing. The line under it says what kind of picture this is.
  if (art) return <div className={media.mount}>
    <div className={media.frame} data-artwork="drawing"><img src={art} alt="" width="384" height="384" decoding="async" loading="lazy"/></div>
    <span className={media.caption}>{drawingNote(tr)}</span>
  </div>;
  return <div className={media.mount}>
    <div className={media.frame} data-artwork={unavailable ? "unavailable" : "empty"} role="img" aria-label={label}>
      <svg viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7"
        strokeLinecap="round" strokeLinejoin="round">
        <path d="M10 9h27a5 5 0 0 1 5 5v19m-3 5a5 5 0 0 1-3 1H11a5 5 0 0 1-5-5V15"/>
        <path d="m6 33 10-11 16 17m-4-12 4-5 10 11M5 5l38 38"/>
        <circle cx="30" cy="16" r="2.5"/>
      </svg>
    </div>
    <span className={media.caption} role={unavailable ? "status" : undefined} aria-hidden={unavailable ? undefined : true}>
      {unavailable ? tr ? "Yüklenemedi" : "Unavailable" : label}
    </span>
  </div>;
}

export function Photograph(props: PhotoProps) {
  const { photo } = props;
  // A replacement must not inherit the previous image's pixels or load state.
  return <Exposure key={JSON.stringify([photo.url, photo.original.sha256, photo.mask, props.dark])} {...props}/>;
}

function Exposure({ photo, model, tr = false, dark, compare = false, waits = false }: PhotoProps) {
  // Another file, mask or ground is another exposure. A new word about the same picture, such as its license, draws nothing again.
  const [unavailable, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const surface = useRef<HTMLCanvasElement>(null);
  const original = useRef<HTMLImageElement>(null);
  const framed = !!photo.mask, tries = useRef(0);
  useEffect(() => {
    if (waits) return;
    if (unavailable) {
      // The server refuses a file while too many are on their way. It is asked for again after a while, but a file that is broken not for ever.
      if (++tries.current > 4) return;
      const again = setTimeout(() => setFailed(false), 15000);
      return () => clearTimeout(again);
    }
    if (!framed) {
      // A server-rendered image may already have loaded before hydration.
      const image = original.current;
      if (image?.complete) {
        if (image.naturalWidth) setReady(true);
        else setFailed(true);
      }
      return;
    }
    const canvas = surface.current;
    if (!canvas) return;
    const image = new Image();
    const theme = matchMedia("(prefers-color-scheme: dark)");
    let active = true;
    const paint = () => {
      if (!active) return;
      try {
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error();
        frame(ctx, image, photo, dark ?? (document.documentElement.dataset.theme ? document.documentElement.dataset.theme === "dark" : theme.matches));
        setReady(true);
      } catch { setFailed(true); }
    };
    const observer = new MutationObserver(paint);
    image.onload = () => {
      if (!active) return;
      paint();
      theme.addEventListener("change",paint);
      observer.observe(document.documentElement, { attributes:true, attributeFilter:["data-theme"] });
    };
    image.onerror = () => { if (active) setFailed(true); };
    image.src = photo.url + "?purpose=frame";
    return () => {
      active = false;
      observer.disconnect();
      theme.removeEventListener("change",paint);
      image.onload = image.onerror = null;
      canvas.getContext("2d")?.clearRect(0,0,frameSize,frameSize);
    };
  },[framed,unavailable,waits]);
  if (unavailable) return <NoPhoto tr={tr} unavailable/>;
  return <figure className={media.mount}>
    <div className={media.frame} data-artwork={ready ? "ready" : "pending"} aria-busy={!ready}>
      {!ready && !waits && <span className={media.wait}><Signal/></span>}
      {waits ? null : framed ? <canvas ref={surface} width={frameSize} height={frameSize} role="img" aria-label={model} /> :
        <img ref={original} loading={compare ? "lazy" : "eager"} decoding="async" onLoad={() => setReady(true)}
          onError={() => { setReady(false); setFailed(true); }} src={photo.url} alt={model}
          width={photo.width} height={photo.height} />}
    </div>
    {ready ? <figcaption className={media.caption}>
      <span>{photo.kind === "enhanced" ? (tr ? "İyileştirilmiş" : "Enhanced") : (tr ? "Özgün" : "Original")} {photo.original.width} x {photo.original.height}
        {framed && (tr ? " (arka plan uyarlandı)" : " (background adapted)")}</span>
      <span><a href={photo.source} rel="noreferrer">{photo.credit}</a>{" · "}
        <a href={photo.license} rel="noreferrer">{tr ? "Lisans" : "License"}</a></span>
    </figcaption> : <span className={media.caption} role="status">{tr ? "Yükleniyor" : "Loading"}</span>}
  </figure>;
}
