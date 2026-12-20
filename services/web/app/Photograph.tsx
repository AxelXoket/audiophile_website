import media from "./media.module.css";
import type { components } from "./catalog.generated";
import { useEffect, useRef, useState } from "react";
import { frame, frameSize, type ImageRecord } from "./frame";

export function ModelSources({sources}: {sources?: components["schemas"]["Product"]["identitySources"]}) {
  if (!sources?.length) return <p>Catalog record. External source unavailable.</p>;
  return <div>{sources.map(item => <p key={item.source}>
    {item.manufacturer ? "Manufacturer" : "Source"}{" "}
    {item.url ? <a href={item.url} rel="noreferrer">{item.source}</a> : item.source}
    {" "}<time dateTime={item.checkedAt}>{item.checkedAt}</time>
  </p>)}</div>;
}

export function Photograph({ photo, model, compare = false }: {
  photo: ImageRecord; model: string; compare?: boolean
}) {
  const [failed, setFailed] = useState<ImageRecord>();
  const surface = useRef<HTMLCanvasElement>(null);
  const framed = !!photo.mask;
  useEffect(() => {
    const canvas = surface.current;
    if (!canvas || !framed) return;
    const image = new Image();
    const theme = matchMedia("(prefers-color-scheme: dark)");
    let active = true;
    const paint = () => {
      if (!active) return;
      try {
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error();
        frame(ctx, image, photo, theme.matches);
      } catch { setFailed(photo); }
    };
    image.onload = () => {
      if (!active) return;
      paint();
      theme.addEventListener("change",paint);
    };
    image.onerror = () => { if (active) setFailed(photo); };
    image.src = photo.url + "?purpose=frame";
    return () => {
      active = false;
      theme.removeEventListener("change",paint);
      image.onload = image.onerror = null;
      canvas.getContext("2d")?.clearRect(0,0,frameSize,frameSize);
    };
  },[photo,framed]);
  if (failed === photo) return null;
  return <figure>
    {framed ? <canvas ref={surface} width={frameSize} height={frameSize} role="img" aria-label={model} /> :
      <img onError={() => setFailed(photo)} src={photo.url} alt={model}
        width={compare ? frameSize : photo.width} height={compare ? frameSize : photo.height}
        className={compare ? media.original : undefined} />}
    <figcaption>{photo.kind === "enhanced" ? "Enhanced" : "Original"} {photo.original.width} x {photo.original.height}
      {framed && " (background adapted)"}{" "}
      <a href={photo.source} rel="noreferrer">{photo.credit}</a>{" "}
      <a href={photo.license} rel="noreferrer">License</a>
    </figcaption>
  </figure>;
}
