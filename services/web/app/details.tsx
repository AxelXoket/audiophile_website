import { LocalTime } from "./Reading";
import { useEffect, useRef, useState } from "react";
import { Gallery, Masthead, Specs, References } from "./CatalogViews";
import { label, money, photos, type Field } from "./catalogDesign";
import s from "./atelier.module.css";
import { browseUrl, detailUrl } from "./catalogDesign";
import { Icon } from "./Icons";
import { Pending } from "./Pending";
import { useDeparture } from "./Studio";
import { selection } from "./selection";
import { homeMarket, pageTitle, workspaceUrl } from "./journey";
import c from "./studio.module.css";
import m from "./motion.module.css";
import { Comments, useDrafts } from "./Comments";
import { Story, VideoReview } from "./Story";
import { data, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useCatalog } from "./useCatalog";
import { catalog, CatalogError, matchedReadings, displayTime, optionalSection, parsePage, publicQuery } from "./catalog";

/** The compared models that are still in the catalog, and the address that shows them. */
type Rest = { names: string[]; href: string };
class Departed extends CatalogError {
  readonly rest?: Rest;
  constructor(rest?: Rest) { super(404); this.rest = rest; }
}

/** The catalog of the market in the address, when the address still names one. */
function catalogOf(url: URL, lang = "") {
  const market = new URLSearchParams(["market", "shipTo", "currency"].flatMap(key => url.searchParams.getAll(key).map(value => [key, value])));
  try { return "/" + lang + "/catalog?" + publicQuery(parsePage(lang, market)); } catch { return undefined; }
}

/** The same page in the other language, with the words of the address as they came. A page with nothing to show still offers it. */
const translated = (url: URL, lang?: string, id?: string) =>
  (lang === "tr" ? "/en" : "/tr") + (id ? "/products/" + encodeURIComponent(id) : "/compare") + url.search;

/** Why a page has nothing to show. A missing product is not an outage, so it is told apart. */
function reason(error: unknown) {
  const status = error instanceof CatalogError ? error.status : 503;
  return { invalid: status === 422 || status === 400, missing: status === 404, rest: error instanceof Departed ? error.rest : undefined,
    status: status === 422 ? 400 : [400,404,409].includes(status) ? status : 503 };
}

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
    const comparison = await client.compare(query, ids, signal).catch(async error => {
      if (!(error instanceof CatalogError) || error.status !== 404) throw error;
      // A chosen model is gone. Each one is asked for, so the page can name those that stayed.
      const found = await Promise.all(ids.map(code => client.product(query, code, signal).then(row => row.data!.variant,
        gone => { if (gone instanceof CatalogError && gone.status === 404) return null; throw gone; })));
      const stay = found.filter(row => row !== null);
      // Every model answers again. The comparison was only late.
      if (stay.length === ids.length) throw new CatalogError(503);
      const address = "/" + lang + "/compare?" + new URLSearchParams([...new URLSearchParams(publicQuery(query)), ...stay.map(row => ["id", row.id])]);
      throw new Departed(stay.length ? { names: stay.map(row => row.brand + " " + row.model),
        href: stay.length > 1 ? address : detailUrl(query, stay[0].id) } : undefined);
    });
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
    const { status, ...why } = reason(error);
    const url = new URL(request.url);
    return data({ ok: false as const, ...why, back: catalogOf(url, params.lang), other: translated(url, params.lang, params.id) }, { status });
  }
}

type DetailProps = { params: { lang?: string; id?: string } };

export default function Details({ params }: DetailProps) {
  return <DetailPage key={params.id} params={params}/>;
}

function DetailPage({ params }: DetailProps) {
  const initial = useLoaderData<typeof loader>();
  const drafts = useDrafts();
  const { page, hidden, error } = useCatalog(initial, params, readDetails);
  const why = !initial.ok ? initial : error === undefined ? null : reason(error);
  // Keep only the layout choice across grant changes in the same document.
  const [reserved, reserve] = useState(false);
  const hasPhoto = !!params.id && !hidden && !!page?.rows.some(row => photos(row).length);
  useEffect(() => {
    if (hasPhoto) reserve(true);
  }, [hasPhoto]);
  // The document arrives with the general title. The tab names the model once the page knows it.
  const model = params.id && page?.rows.length === 1 ? page.rows[0].variant.brand + " " + page.rows[0].variant.model : "";
  useEffect(() => {
    if (!model) return;
    const general = document.title;
    document.title = model + " \u00b7 " + pageTitle("/");
    return () => { document.title = general; };
  }, [model]);
  const [leaving, leave] = useDeparture();
  const tr = params.lang === "tr";
  // A page that lost its product still leads back to the market it was opened for.
  const market = useRef<string | undefined>(initial.ok ? undefined : initial.back);
  if (page) market.current = page.back;
  const back = market.current ?? browseUrl(homeMarket(tr ? "tr" : "en"),{});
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
  // The last address that worked serves while the page is lost. A page that never loaded uses its own address.
  const speech = useRef<string | undefined>(initial.ok ? undefined : initial.other);
  if (page) speech.current = languageUrl;
  // One block for a product and a comparison: two text links, which a 390 pixel phone shows side by side.
  const previews=page && <div className={c.previews}>
    <a className={m.inkLink} href={workspaceUrl("research",page.query,ids)!}>{tr ? "Derin araştırma önizlemesi" : "Deep research preview"}</a>
    <a className={m.inkLink} href={workspaceUrl("assistant",page.query,ids)!}>{tr ? "Asistan önizlemesi" : "Assistant preview"}</a>
  </div>;
  return <div className={s.site}>
    <Masthead tr={tr} place="catalog" inside page={page?.query} other={speech.current}/>
    {(hidden || leaving) && <Pending tr={tr}/>}
    {!page && !hidden && <div className={s.wrap + " " + c.failure}>
      <h1>{params.id ? tr ? "Ürün ayrıntıları" : "Product details" : tr ? "Karşılaştırma" : "Comparison"}</h1>
      <p role="alert">{why?.missing ? params.id ? tr ? "Bu ürün katalogda yok." : "This product is not in the catalog." :
          tr ? "Seçtiğin modellerden en az biri artık katalogda yok." : "At least one chosen model has left the catalog." :
        params.id ? tr ? "Ürün bilgisi alınamadı." : "Product data unavailable." :
        !initial.ok && initial.invalid ? tr ? "Karşılaştırma için iki ile beş farklı model seç." : "Choose two to five different models to compare." :
        tr ? "Karşılaştırma alınamadı. Yeniden dene." : "Comparison unavailable. Try again."}</p>
      {why?.rest && <p>{tr ? "Katalogda kalanlar: " : "Still in the catalog: "}{why.rest.names.join(", ")}</p>}
      <div className={c.links+" "+s.row}>
        {why?.rest && <a href={why.rest.href}>{why.rest.names.length > 1 ? tr ? "Kalanları karşılaştır" : "Compare the rest" : tr ? "Kalan modeli aç" : "Open the remaining model"}</a>}
        <a href={back}>{tr ? "Kataloğa dön" : "Back to catalog"}</a>
        {/* Asking again cannot bring a missing product back. */}
        {!why?.missing && <button onClick={() => { leave(); location.reload(); }}>{tr ? "Tekrar dene" : "Try again"}</button>}</div>
    </div>}
    {page && <div className={s.wrap + " " + c.detail + (hidden || leaving ? "" : " " + m.ready)} hidden={hidden}>
    <div className={c.utility}>
      <a className={m.backLink} href={back}><Icon name="back" size={16}/>{tr ? "Kataloğa dön" : "Back to catalog"}</a>
      <span>{page.query.market} / {page.query.shipTo} · {page.query.currency}</span>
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
        {row.lowestOffer && <div className={c.total}>{tr ? "Teslimat dahil en düşük fiyat" : "Lowest delivered total"} {row.lowestTotal != null && money(row.lowestTotal,row.lowestOffer.currency,tr)} ({label("condition",row.lowestOffer.condition,tr)})
          <div>{tr ? "Kaynak" : "Source"} {row.lowestOffer.url ? <a href={row.lowestOffer.url} rel="noreferrer">{row.lowestOffer.source}</a>
            : row.lowestOffer.source} <LocalTime value={row.lowestOffer.observedAt} tr={tr}/></div>
        </div>}
        {params.id && <div className={c.offerSummary}>
          {row.lowestTotal == null && <span>{tr ? "Teslimat dahil fiyat yok." : "No delivered total available."}</span>}
          <a className={c.watch+" "+s.tune} href={workspaceUrl("watches",page.query,[params.id])!}>{tr ? "Fiyatı takip et" : "Watch price"}</a>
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
      <Story product={row} tr={tr}/>
      {params.id && !hidden && <VideoReview tr={tr} clip={row.reviewVideo}
        key={row.reviewVideo && [row.variant.id,row.reviewVideo.market,row.reviewVideo.revision,row.reviewVideo.videoId,
          row.reviewVideo.checkedAt].join(":")}/>}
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
          page.offers.map(({ source, section, quote, total, estimate, alertEligible }, i) => {
            const unknown = tr ? "belirtilmemiş" : "not stated";
            const fee = (amount?: number | null) => amount == null ? unknown : money(amount,quote.destination.currency,tr);
            return <p className={c.offer} key={i}>
            <strong>{money(quote.price,quote.destination.currency,tr)}</strong> · {total === null ? tr ? "Teslimat bedeli belirsiz" : "Delivery total unknown" :
              (tr ? "Teslimat dahil " : "Delivered total ") + money(total,quote.destination.currency,tr)}
            <br/>{label("condition", quote.condition ?? "unknown", tr)} · {tr ? {local:"Yerel",import:"İthal",other:"Diğer"}[section] :
              {local:"Local",import:"Import",other:"Other"}[section]} · {quote.destination.market} / {quote.destination.shipTo} · <LocalTime value={quote.observedAt} tr={tr}/>
            <br/>{tr ? "Stok" : "Stock"} {quote.stock ?? unknown} · {tr ? "Kargo" : "Shipping"} {fee(quote.shipping)} · {tr ? "Vergi" : "Tax"} {fee(quote.tax)}
            <br/>{quote.deliveryConfirmed ? (tr ? "Teslimat doğrulandı" : "Delivery confirmed") : (tr ? "Teslimat teyitsiz" : "Delivery unconfirmed")}
            {" · "}{alertEligible ? (tr ? "Takibe uygun" : "Watch eligible") : (tr ? "Takibe uygun değil" : "Not watch eligible")}
            <br />{tr ? "Kaynak" : "Source"} {quote.url ? <a href={quote.url} rel="noreferrer">{source} {tr ? "ürün sayfası" : "product page"}</a> : source}
            {estimate && (estimate.rate && estimate.total != null ? <>
              {(tr ? " · Tahmini " : " · Estimated ") + money(estimate.total,estimate.currency,tr) + " "}
              <a href={estimate.rate.url} rel="noreferrer">{estimate.rate.source} <LocalTime value={estimate.rate.publishedAt} tr={tr}/></a>
            </> : tr ? " · Kur bilgisi yok" : " · Conversion unavailable")}
            </p>;
          })}
      </section>
      <section className={page.measurements?.length===0 ? c.noReadings : undefined}><h2>{tr ? "Ölçümler" : "Measurements"}</h2>
      {!page.measurements ? <p role="status">{tr ? "Ölçümler alınamadı." : "Measurements unavailable."}</p> :
        !page.measurements.length ? <p>{tr ? "Sonuç bulunamadı." : "No results."}</p> : page.measurements.map((field,i) =>
          <Measurement key={i} field={field} tr={tr}/>)}
      </section>
    </>}
    {params.id && !hidden && <Comments key={params.id} product={params.id} drafts={drafts} tr={tr}/>}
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
      <polyline points={points.join(" ")} fill="none" stroke="var(--signal)" strokeWidth="2"/>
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
