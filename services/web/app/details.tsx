import { LocalTime } from "./Reading";
import { useEffect, useState } from "react";
import type { components } from "./catalog.generated";
import { Gallery, Masthead, Specs, References } from "./CatalogViews";
import { label, photos, type Field } from "./catalogDesign";
import s from "./atelier.module.css";
import { browseUrl, detailUrl } from "./catalogDesign";
import { Icon } from "./Icons";
import { Pending } from "./Pending";
import { useDeparture } from "./Studio";
import { selection } from "./selection";
import { homeMarket, workspaceUrl } from "./journey";
import c from "./studio.module.css";
import m from "./motion.module.css";
import { Comments } from "./Comments";
import { data, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useCatalog } from "./useCatalog";
import { catalog, CatalogError, matchedReadings, displayTime, optionalSection, parsePage, publicQuery } from "./catalog";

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
    const byModel = await Promise.all(ids.map(code => optionalSection(client.measurements(query, code, signal))));
    signal.throwIfAborted();
    return { ok: true as const, rows: comparison.data!, back, query, synthetic: comparison.synthetic,
      readings: byModel.map((row,i) => matchedReadings(comparison.data![i], row?.data ?? null)), remaining: displayTime(comparison, ...byModel) };
  }
  const context = { ...query, sourceCurrency: sources[0] };
  const [detail, offers, measurements] = await Promise.all([
    client.product(query, id, signal),
    optionalSection(client.prices(context, id, signal)),
    optionalSection(client.measurements(query, id, signal))
  ]);
  signal.throwIfAborted();
  const remaining = displayTime(detail, offers, measurements);
  return { ok: true as const, rows: [detail.data!], back, remaining, query, synthetic: detail.synthetic, source: sources[0],
    offers: offers?.data ?? null, measurements: matchedReadings(detail.data!, measurements?.data ?? null) };
}

export async function loader({ params, request }: LoaderFunctionArgs) {
  try {
    return await readDetails(process.env.BFF_ORIGIN ?? "", new URL(request.url), params, request.signal);
  } catch (error) {
    request.signal.throwIfAborted();
    const status = error instanceof CatalogError ? error.status : 503;
    return data({ ok: false as const, invalid: status === 422 || status === 400 }, { status: status === 422 ? 400 : [400,404,409].includes(status) ? status : 503 });
  }
}

type DetailProps = { params: { lang?: string; id?: string } };

export default function Details({ params }: DetailProps) {
  return <DetailPage key={params.id} params={params}/>;
}

function DetailPage({ params }: DetailProps) {
  const initial = useLoaderData<typeof loader>();
  const { page, hidden } = useCatalog(initial, params, readDetails);
  // Keep only the layout choice across grant changes in the same document.
  const [reserved, reserve] = useState(false);
  const hasPhoto = !!params.id && !hidden && !!page?.rows.some(row => photos(row).length);
  useEffect(() => {
    if (hasPhoto) reserve(true);
  }, [hasPhoto]);
  const [leaving, leave] = useDeparture();
  const tr = params.lang === "tr";
  const back = page?.back ?? browseUrl(homeMarket(tr ? "tr" : "en"),{});
  const query = page?.query;
  const ids = page?.rows.map(row => row.variant.id) ?? [];
  const comparison = (codes:string[], lang = query?.lang) => {
    const args = new URLSearchParams(query ? publicQuery(query) : "");
    for (const id of codes) args.append("id",id);
    return "/" + lang + "/compare?" + args;
  };
  const other = tr ? "en" : "tr";
  const languageUrl = page && params.id ? detailUrl({...page.query,lang:other}, params.id) +
    (page.source ? "&sourceCurrency=" + page.source : "") : comparison(ids,other);
  const previews=page && <div className={params.id ? c.previews : c.links}>
    <a className={params.id ? m.inkLink : m.plainLink} href={workspaceUrl("research",page.query,ids)!}>{tr ? "Derin araştırma önizlemesi" : "Deep research preview"}</a>
    <a className={params.id ? m.inkLink : m.plainLink} href={workspaceUrl("assistant",page.query,ids)!}>{tr ? "Asistan önizlemesi" : "Assistant preview"}</a>
  </div>;
  return <div className={s.site}>
    <Masthead tr={tr}/>
    {(hidden || leaving) && <Pending tr={tr}/>}
    {!page && !hidden && <div className={s.wrap + " " + c.failure}>
      <h1>{params.id ? tr ? "Ürün ayrıntıları" : "Product details" : tr ? "Karşılaştırma" : "Comparison"}</h1>
      <p role="alert">{params.id ? tr ? "Ürün bilgisi alınamadı." : "Product data unavailable." :
        !initial.ok && initial.invalid ? tr ? "Karşılaştırma için iki ile beş farklı model seç." : "Choose two to five different models to compare." :
        tr ? "Karşılaştırma alınamadı. Yeniden dene." : "Comparison unavailable. Try again."}</p>
      <div className={c.links}><a href={back}>{tr ? "Kataloğa dön" : "Back to catalog"}</a>
        <button onClick={() => { leave(); location.reload(); }}>{tr ? "Tekrar dene" : "Try again"}</button></div>
    </div>}
    {page && <div className={s.wrap + " " + c.detail + (hidden || leaving ? "" : " " + m.ready)} hidden={hidden}>
    <div className={c.utility}>
      <a className={m.backLink} href={back}><Icon name="back" size={16}/>{tr ? "Kataloğa dön" : "Back to catalog"}</a>
      <span>{page.query.market} / {page.query.shipTo} · {page.query.currency}</span>
      <a className={m.plainLink} href={languageUrl} hrefLang={other} lang={other}>{tr ? "English" : "Türkçe"}</a>
    </div>
    {!params.id && <h1>{tr ? "Karşılaştırma" : "Comparison"} <span>({ids.length})</span></h1>}
    {page.synthetic && <p className={c.warning} role="note">{tr ? "Örnek ürün ve fiyat verileri." : "Sample products and prices."}</p>}
    {!params.id && previews}
    <div className={params.id ? s.single+" "+c.product : s.compare} tabIndex={params.id ? undefined : 0}
      role={params.id ? undefined : "region"} aria-label={params.id ? undefined : tr ? "Ürün karşılaştırması" : "Product comparison"}>
    {page.rows.map((row, index) => <article key={row.variant.id}
      className={params.id && !reserved && !hasPhoto ? c.compact : undefined}>
      {params.id ? <h1 tabIndex={-1}><span lang="en">{row.variant.brand}</span> {row.variant.model}</h1> :
        <h2 tabIndex={-1}><span lang="en">{row.variant.brand}</span> {row.variant.model}</h2>}
      {params.id && !hidden && <Gallery product={row} tr={tr}/>}
      <div className={c.specifications}>
        <Specs product={row} tr={tr}/>
        {row.lowestOffer && <div className={c.total}>{tr ? "Teslimat dahil en düşük fiyat" : "Lowest delivered total"} {row.lowestTotal} {row.lowestOffer.currency} ({label("condition",row.lowestOffer.condition,tr)})
          <div>{tr ? "Kaynak" : "Source"} {row.lowestOffer.url ? <a href={row.lowestOffer.url} rel="noreferrer">{row.lowestOffer.source}</a>
            : row.lowestOffer.source} <LocalTime value={row.lowestOffer.observedAt} tr={tr}/></div>
        </div>}
        {params.id && <div className={c.offerSummary}>
          {row.lowestTotal == null && <span>{tr ? "Teslimat dahil fiyat yok." : "No delivered total available."}</span>}
          <a className={c.watch} href={workspaceUrl("watches",page.query,[params.id])!}>{tr ? "Fiyatı takip et" : "Watch price"}</a>
          <a href="#offers">{tr ? "Tekliflere git" : "Go to offers"} <Icon name="arrow" size={15}/></a>
        </div>}
      </div>
      {!params.id && !hidden && <Gallery product={row} tr={tr}/>}
      {page.readings && <>
        <div className={c.editChoice}>
          <a href={detailUrl(page.query,row.variant.id)}>{tr ? "Ürün ayrıntıları" : "Product details"}</a>
          <button type="button" aria-label={(tr ? "Kaldır " : "Remove ") + row.variant.brand + " " + row.variant.model}
            onClick={() => {
              const remaining = ids.filter(id => id !== row.variant.id);
              try { selection(sessionStorage).save(remaining); } catch { /* Keep the URL usable without storage. */ }
              leave();
              location.assign(remaining.length > 1 ? comparison(remaining) : detailUrl(page.query,remaining[0]));
            }}>{tr ? "Kaldır" : "Remove"}<Icon name="close" size={15}/></button>
        </div>
      </>}
      <div>
      {page.readings && <>
        <h3>{tr ? "Ölçümler" : "Measurements"}</h3>
        {!page.readings[index] ? <p>{tr ? "Ölçümler alınamadı." : "Measurements unavailable."}</p> :
          !page.readings[index]?.length ? <p>{tr ? "Ölçüm yok." : "No measurements."}</p> :
          page.readings[index]?.map((field,i) => <Measurement key={i} field={field} tr={tr} />)}
      </>}
      <p>{tr ? "Katalog kodu" : "Catalog ID"} {row.variant.id}</p>
      {params.id && !hidden && !row.reviewVideo && <p>{tr ? "Doğrulanmış video incelemesi yok." : "No verified video review available."}</p>}
      {params.id && !hidden && row.reviewVideo && <ReviewPlayer
        key={[row.variant.id,row.reviewVideo.market,row.reviewVideo.revision,row.reviewVideo.videoId,
          row.reviewVideo.checkedAt].join(":")} clip={row.reviewVideo} tr={tr} />}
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
      </div>
    </article>)}
    </div>
    {params.id && previews}
    {page.offers !== undefined && <>
      <section>
          <h2 id="offers" tabIndex={-1}>{tr ? "Satış teklifleri" : "Offers"}</h2>
          <form method="get" className={c.links} onSubmit={leave}>
            {(["market","shipTo","currency"] as const).map(key => <input type="hidden" key={key} name={key} value={page.query[key]}/>)}
            <label>{tr ? "Teklif para birimi" : "Offer currency"}
              <input required name="sourceCurrency" pattern="[A-Z]{3}" maxLength={3} defaultValue={page.source || page.query.currency}/>
            </label>
            <button className={s.primary}>{tr ? "Teklifleri getir" : "View offers"}</button>
          </form>
          {page.source && page.source !== page.query.currency && <p>{tr ? "Kur tahminleri fiyat takibinde kullanılmaz." : "Price watches exclude currency estimates."}</p>}
          {!page.offers ? <p role="status">{tr ? "Teklifler alınamadı." : "Offers unavailable."}</p> : !page.offers.length ? <p>{tr ? "Sonuç bulunamadı." : "No results."}</p> :
          page.offers.map(({ source, section, quote, total, estimate, alertEligible }, i) => <p className={c.offer} key={i}>
            {label("condition", quote.condition ?? "unknown", tr)} {tr ? {local:"Yerel",import:"İthal",other:"Diğer"}[section] : section} {quote.destination.market} / {quote.destination.shipTo} <LocalTime value={quote.observedAt} tr={tr}/>{" "}
            {quote.price} {quote.destination.currency}{" "}
            {total === null ? tr ? "Teslimat bedeli belirsiz" : "Delivery total unknown" : (tr ? "Teslimat dahil " : "Delivered total ") + total + " " + quote.destination.currency}
            <br/>{tr ? "Stok" : "Stock"} {quote.stock ?? "?"} · {tr ? "Kargo" : "Shipping"} {quote.shipping ?? "?"} · {tr ? "Vergi" : "Tax"} {quote.tax ?? "?"} {quote.destination.currency}
            <br/>{quote.deliveryConfirmed ? (tr ? "Teslimat doğrulandı" : "Delivery confirmed") : (tr ? "Teslimat teyitsiz" : "Delivery unconfirmed")}
            {" · "}{alertEligible ? (tr ? "Takibe uygun" : "Watch eligible") : (tr ? "Takibe uygun değil" : "Not watch eligible")}
            <br />{tr ? "Kaynak" : "Source"} {quote.url ? <a href={quote.url} rel="noreferrer">{source} {tr ? "ürün sayfası" : "product page"}</a> : source}
            {estimate && (estimate.rate && estimate.total != null ? <>
              {(tr ? " Tahmini " : " Estimated ") + estimate.total + " " + estimate.currency + " "}
              <a href={estimate.rate.url} rel="noreferrer">{estimate.rate.source} <LocalTime value={estimate.rate.publishedAt} tr={tr}/></a>
            </> : tr ? " Kur bilgisi yok" : " Conversion unavailable")}
          </p>)}
      </section>
      <section className={page.measurements?.length===0 ? c.noReadings : undefined}><h2>{tr ? "Ölçümler" : "Measurements"}</h2>
      {!page.measurements ? <p role="status">{tr ? "Ölçümler alınamadı." : "Measurements unavailable."}</p> :
        !page.measurements.length ? <p>{tr ? "Sonuç bulunamadı." : "No results."}</p> : page.measurements.map((field,i) =>
          <Measurement key={i} field={field} tr={tr}/>)}
      </section>
    </>}
    {params.id && !hidden && <Comments key={params.id} product={params.id} tr={tr}/>}
    </div>}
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
    <p>{tr ? "Belirsizlik" : "Uncertainty"} · {curve.uncertainty == null ? tr ? "Belirtilmedi" : "Unspecified" : "± " + curve.uncertainty + " " + unit}</p>
    {!!field.incompatibleWith.length && <p>{tr ? "Kıyaslanamaz" : "Incompatible"} · {field.incompatibleWith.map(item => item.variantId + " (" + item.reason + ")").join(", ")}</p>}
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
  const [ready, setReady] = useState(false);
  return <section aria-label={tr ? "Video incelemesi" : "Video review"}>
    <h2>{tr ? "Video incelemesi" : "Video review"}</h2>
    <p>{clip.channel} ({clip.lang}) <LocalTime value={clip.publishedAt} tr={tr}/></p>
    <p>{tr ? "Yöntem" : "Review method"} {clip.method} · {tr ? "Açıklama" : "Disclosure"} {clip.disclosure}</p>
    <p>{tr ? "Video izninin bitişi" : "Video approval expires"} <LocalTime value={clip.expiresAt} tr={tr}/>.</p>
    <p>{tr ? "Oynatıcıyı açtığınızda tarayıcınız YouTube’a bağlanır." : "Opening the player connects your browser to YouTube."}</p>
    <button type="button" aria-expanded={open} onClick={() => { setReady(false); play(!open); }}>
      {open ? tr ? "Oynatıcıyı kapat" : "Close player" : tr ? "Videoyu aç" : "Open video review"}
    </button>
    {open && !ready && <Pending tr={tr} compact/>}
    {open && <iframe onLoad={() => setReady(true)} title={tr ? clip.channel + " incelemesi" : "Review by " + clip.channel} width="100%" height="270"
      src={"https://www.youtube-nocookie.com/embed/" + clip.videoId}
      referrerPolicy="strict-origin-when-cross-origin" allow="encrypted-media; picture-in-picture" allowFullScreen />}
    {open && <p>{tr ? "Video açılmazsa aşağıdaki bağlantıyı deneyin." : "If playback fails, try the source below."}</p>}
    <p>{tr ? "Kaynak" : "Source"} <a href={"https://www.youtube.com/watch?v=" + clip.videoId} rel="noreferrer">
      {clip.channel} · YouTube</a></p>
  </section>;
}
