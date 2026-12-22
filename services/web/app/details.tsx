import { useState } from "react";
import type { components } from "./catalog.generated";
import { Gallery, Masthead, Specs, References } from "./CatalogViews";
import { label, type Field } from "./catalogDesign";
import s from "./atelier.module.css";
import { Comments } from "./Comments";
import { data, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useCatalog } from "./useCatalog";
import { catalog, CatalogError, displayTime, optionalSection, parsePage, publicQuery } from "./catalog";

async function readDetails(origin: string, url: URL, { lang, id }: { lang?: string; id?: string }, signal: AbortSignal) {
  const search = url.searchParams;
  const ids = search.getAll("id");
  if (!id) search.delete("id");
  const sources = search.getAll("sourceCurrency");
  if (id) search.delete("sourceCurrency");
  if (sources.length > 1 || (sources.length && !/^[A-Z]{3}$/.test(sources[0])) ||
      [...search.keys()].some(k => !["market", "shipTo", "currency"].includes(k)))
    throw new CatalogError(400);
  const query = parsePage(lang ?? "", search);
  const client = catalog(origin);
  const back = "/" + lang + "/catalog?" + publicQuery(query);
  if (!id) {
    const comparison = await client.compare(query, ids, signal);
    return { ok: true as const, rows: comparison.data!, back, remaining: displayTime(comparison) };
  }
  const context = { ...query, sourceCurrency: sources[0] };
  const [detail, offers, measurements] = await Promise.all([
    client.product(query, id, signal),
    optionalSection(client.prices(context, id, signal)),
    optionalSection(client.measurements(query, id, signal))
  ]);
  signal.throwIfAborted();
  const remaining = displayTime(detail, offers, measurements);
  return { ok: true as const, rows: [detail.data!], back, remaining,
    offers: offers?.data ?? null, measurements: measurements?.data ?? null };
}

export async function loader({ params, request }: LoaderFunctionArgs) {
  try {
    return await readDetails(process.env.BFF_ORIGIN ?? "", new URL(request.url), params, request.signal);
  } catch (error) {
    request.signal.throwIfAborted();
    const status = error instanceof CatalogError ? error.status : 503;
    return data({ ok: false as const }, { status: status === 422 ? 400 : [400,404,409].includes(status) ? status : 503 });
  }
}

export default function Details({ params }: { params: { lang?: string; id?: string } }) {
  const { page, hidden } = useCatalog(useLoaderData<typeof loader>(), params, readDetails);
  if (!page && hidden) return null;
  const tr = params.lang === "tr";
  if (!page) return <p role="alert">{tr ? "Ürün bilgisi alınamadı." : "Product data unavailable."}</p>;
  return <div className={s.site} hidden={hidden}>
    <Masthead tr={tr} back={page.back}/>
    <div className={s.wrap}>
    <div className={params.id ? s.single : s.compare} tabIndex={params.id ? undefined : 0}
      role={params.id ? undefined : "region"} aria-label={params.id ? undefined : tr ? "Ürün karşılaştırması" : "Product comparison"}>
    {page.rows.map(row => <article key={row.variant.id}>
      <h1>{row.variant.brand} {row.variant.model}</h1>
      {!hidden && <Gallery product={row} tr={tr}/>}
      <Specs product={row} tr={tr}/>
      <p>{tr ? "Katalog kodu" : "Catalog ID"} {row.variant.id}</p>
      {params.id && !hidden && !row.reviewVideo && <p>{tr ? "Doğrulanmış video incelemesi yok." : "No verified video review available."}</p>}
      {params.id && !hidden && row.reviewVideo && <ReviewPlayer
        key={[row.variant.id,row.reviewVideo.market,row.reviewVideo.revision,row.reviewVideo.videoId,
          row.reviewVideo.checkedAt].join(":")} clip={row.reviewVideo} tr={tr} />}
      {row.lowestOffer && <div>{tr ? "Teslimat dahil en düşük fiyat" : "Lowest delivered total"} {row.lowestTotal} {row.lowestOffer.currency} ({label("condition",row.lowestOffer.condition,tr)})
        <div>{tr ? "Kaynak" : "Source"} {row.lowestOffer.url ? <a href={row.lowestOffer.url} rel="noreferrer">{row.lowestOffer.source}</a>
          : row.lowestOffer.source} {row.lowestOffer.observedAt}</div>
      </div>}
      {row.editorial?.map(item => <p key={item.digest}>
        {item.body}<br />{tr ? "Kaynak" : "Source"} <a href={item.url} rel="noreferrer">{item.source} {item.license}</a>
      </p>)}
      {row.reviews?.map(review => <p key={review.url}>
        {review.category}<br />{tr ? "Kaynak" : "Source"} <a href={review.url} rel="noreferrer">{review.source} {review.license}</a>
      </p>)}
      {row.compatibility?.results.map((test,i) => <p key={i}>
        {test.feature} {test.supported ? tr ? "Destekleniyor" : "Supported on" : tr ? "Desteklenmiyor" : "Unavailable on"} {Object.values(test.setup).join(" / ")}
        <br />{tr ? "Kaynaklar" : "Sources"} {test.proofs.map(p => <a key={p.digest} href={p.url} rel="noreferrer"> {p.source} {p.license}</a>)}
      </p>)}
    </article>)}
    </div>
    {page.offers !== undefined && <>
      <section>
          <h2>{tr ? "Satış teklifleri" : "Offers"}</h2>
          {!page.offers ? <p role="status">{tr ? "Teklifler alınamadı." : "Offers unavailable."}</p> : !page.offers.length ? <p>{tr ? "Sonuç bulunamadı." : "No results."}</p> :
          page.offers.map(({ source, section, quote, total, estimate }, i) => <p key={i}>
            {label("condition", quote.condition ?? "unknown", tr)} {tr ? {local:"Yerel",import:"İthal",other:"Diğer"}[section] : section} {quote.destination.market} / {quote.destination.shipTo} {quote.observedAt}{" "}
            {quote.price} {quote.destination.currency}{" "}
            {total === null ? tr ? "Teslimat bedeli belirsiz" : "Delivery total unknown" : (tr ? "Teslimat dahil " : "Delivered total ") + total + " " + quote.destination.currency}
            <br />{tr ? "Kaynak" : "Source"} {quote.url ? <a href={quote.url} rel="noreferrer">{source} {tr ? "ürün sayfası" : "product page"}</a> : source}
            {estimate && (estimate.rate && estimate.total != null ? <>
              {(tr ? " Tahmini " : " Estimated ") + estimate.total + " " + estimate.currency + " "}
              <a href={estimate.rate.url} rel="noreferrer">{estimate.rate.source} {estimate.rate.publishedAt}</a>
            </> : tr ? " Kur bilgisi yok" : " Conversion unavailable")}
          </p>)}
      </section>
      <h2>{tr ? "Ölçümler" : "Measurements"}</h2>
      {!page.measurements ? <p role="status">{tr ? "Ölçümler alınamadı." : "Measurements unavailable."}</p> :
        !page.measurements.length ? <p>{tr ? "Sonuç bulunamadı." : "No results."}</p> : page.measurements.map((field,i) =>
          <Measurement key={i} field={field} tr={tr}/>)}
    </>}
    {params.id && !hidden && <Comments key={params.id} product={params.id} />}
    </div>
  </div>;
}

function Measurement({ field, tr }: { field: Field; tr: boolean }) {
  const { curve, unit, kind } = field.value;
  if (!curve) return null;
  const samples = curve.points;
  const values = samples.map(p => p.value);
  const low = Math.min(...values), high = Math.max(...values);
  const start = Math.log(samples[0].hz), end = Math.log(samples.at(-1)!.hz);
  const points = samples.map(p => {
    const x = 20 + 560 * (Math.log(p.hz)-start) / (end-start);
    const y = high === low ? 90 : 160 - 140 * (p.value-low) / (high-low);
    return x.toFixed(2) + "," + y.toFixed(2);
  });
  return <section className={s.curve}>
    <h3>{kind} · {curve.channel}</h3>
    <svg viewBox="0 0 600 180" role="img" aria-label={kind + " · " + curve.rig}>
      <path d="M20 20V160H580 M20 90H580" fill="none" stroke="var(--line)"/>
      <polyline points={points.join(" ")} fill="none" stroke="var(--brass)" strokeWidth="2"/>
    </svg>
    <p>{samples[0].hz} - {samples.at(-1)!.hz} Hz · {low} - {high} {unit}</p>
    <p>{curve.method} {curve.methodVersion} · {curve.rig} · {curve.calibration} · {curve.software} · {curve.fit} · {curve.baseline}</p>
    <References field={field}/>
    <details><summary>{tr ? "Ölçüm noktaları" : "Measurement points"} ({samples.length})</summary>
      <table><thead><tr><th>Hz</th><th>{unit}</th></tr></thead><tbody>
        {samples.map(p => <tr key={p.hz}><td>{p.hz}</td><td>{p.value}</td></tr>)}
      </tbody></table>
    </details>
  </section>;
}

type Clip = NonNullable<components["schemas"]["Product"]["reviewVideo"]>;
function ReviewPlayer({ clip, tr }: { clip: Clip; tr: boolean }) {
  const [open, play] = useState(false);
  return <section aria-label={tr ? "Video incelemesi" : "Video review"}>
    <h2>{tr ? "Video incelemesi" : "Video review"}</h2>
    <p>{clip.channel} ({clip.lang}) <time dateTime={clip.publishedAt}>{clip.publishedAt.slice(0,10)}</time></p>
    <p>{tr ? "Yöntem" : "Review method"} {clip.method} · {tr ? "Açıklama" : "Disclosure"} {clip.disclosure}</p>
    <p>{tr ? "Video izninin bitişi" : "Video approval expires"} <time dateTime={clip.expiresAt}>{clip.expiresAt}</time>.</p>
    <p>{tr ? "Oynatıcıyı açtığınızda tarayıcınız YouTube’a bağlanır." : "Opening the player connects your browser to YouTube."}</p>
    <button type="button" aria-expanded={open} onClick={() => play(!open)}>
      {open ? tr ? "Oynatıcıyı kapat" : "Close player" : tr ? "Videoyu aç" : "Open video review"}
    </button>
    {open && <iframe title={tr ? clip.channel + " incelemesi" : "Review by " + clip.channel} width="100%" height="270"
      src={"https://www.youtube-nocookie.com/embed/" + clip.videoId}
      referrerPolicy="strict-origin-when-cross-origin" allow="encrypted-media; picture-in-picture" allowFullScreen />}
    {open && <p>{tr ? "Video açılmazsa aşağıdaki bağlantıyı deneyin." : "If playback fails, try the source below."}</p>}
    <p>{tr ? "Kaynak" : "Source"} <a href={"https://www.youtube.com/watch?v=" + clip.videoId} rel="noreferrer">
      {clip.channel} · YouTube</a></p>
  </section>;
}
