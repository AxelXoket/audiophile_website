import { LocalTime } from "./Reading";
import { useEffect, useRef, useState } from "react";
import { drawingOf } from "./illustrations";
import { Compare, Full, Gallery, LibraryAlert, ListPrice, Masthead, noPrice, oneMore, Save, Specs, References, useChosen, useLibrary } from "./CatalogViews";
import { label, money, photos, placeName, type Field } from "./catalogDesign";
import s from "./atelier.module.css";
import { browseUrl, compareUrl, detailUrl } from "./catalogDesign";
import { Icon } from "./Icons";
import { Pending, retryName } from "./Pending";
import { useDeparture } from "./Studio";
import { homeAddress, homeMarket, lastList, modelTitle, workspaceUrl } from "./journey";
import c from "./studio.module.css";
import m from "./motion.module.css";
import { Comments, useDrafts } from "./Comments";
import { Beside, Story, summary, VideoReview } from "./Story";
import { data, redirect, useLoaderData, useRouteLoaderData } from "react-router";
import type { loader as documentLoader } from "./root";
import type { LoaderFunctionArgs } from "react-router";
import { useCatalog } from "./useCatalog";
import { catalog, CatalogError, matchedReadings, displayTime, optionalSection, parsePage, publicQuery, readOrigin, snapshotOf } from "./catalog";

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
/** The sentence of an empty offer list. It names the currency that was asked for, since another one may have offers. */
const noOffers = (currency: string, tr: boolean) => tr ? currency + " ile satış teklifi yok." : "No offers in " + currency + ".";
/** Why the list is empty while no store is connected. Take this sentence out together with the first store. */
const noStore = (tr: boolean) => tr ? "Mağaza fiyatı yok: henüz bağlı bir mağaza yok." : "No store price: no store is connected yet.";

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
      throw new Departed(stay.length ? { names: stay.map(row => row.brand + " " + row.model),
        href: stay.length > 1 ? compareUrl(query, stay.map(row => row.id)) : detailUrl(query, stay[0].id) } : undefined);
    });
    const byModel = await Promise.all(ids.map(code => optionalSection(client.measurements(query, code, signal))));
    signal.throwIfAborted();
    return { ok: true as const, rows: comparison.data!, back, query, asked: client.asked, snapshot: snapshotOf(comparison), partial: byModel.includes(null),
      synthetic: comparison.synthetic,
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
  return { ok: true as const, rows: [detail.data!], back, remaining, query, asked: client.asked, snapshot: snapshotOf(detail), partial: !offers || !measurements,
    synthetic: detail.synthetic, source: sources[0],
    offers: offers?.data ?? null, measurements: matchedReadings(detail.data!, measurements?.data ?? null) };
}

export async function loader({ params, request }: LoaderFunctionArgs) {
  // An address that names no market opens in the home market.
  const placed = homeAddress(new URL(request.url));
  if (placed) throw redirect(placed);
  try {
    return await readDetails(readOrigin(), new URL(request.url), params, request.signal);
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
  const { page, hidden, error, go } = useCatalog(initial, params, readDetails);
  const why = !initial.ok ? initial : error === undefined ? null : reason(error);
  // Keep only the layout choice across grant changes in the same document.
  const [reserved, reserve] = useState(false);
  const hasPhoto = !!params.id && !!page?.rows.some(row => photos(row).length);
  useEffect(() => {
    if (hasPhoto) reserve(true);
  }, [hasPhoto]);
  // The document arrives with the name of its model. While the page shows none, in the background too, the tab has the general name.
  const general = useRouteLoaderData<typeof documentLoader>("root")?.title;
  const model = params.id && page?.rows.length === 1 ? page.rows[0].variant.brand + " " + page.rows[0].variant.model : "";
  useEffect(() => {
    if (params.id && general) document.title = model ? modelTitle(model) : general;
  }, [model]);
  const [leaving, leave] = useDeparture();
  // The part of the header that is still in the window takes no share of the middle.
  const under = (node: HTMLElement | null) => { if (node) node.style.top = Math.max(0,document.querySelector("header")!.getBoundingClientRect().bottom) + "px"; };
  // A comparison has no bookmark, so it only asks who is here.
  const library = useLibrary(!!params.id);
  const choice = useChosen(), chosen = choice.ids;
  const tr = params.lang === "tr";
  // A page that lost its product still leads back to the market it was opened for.
  const market = useRef<string | undefined>(initial.ok ? undefined : initial.back);
  if (page) market.current = page.back;
  const whole = market.current ?? browseUrl(homeMarket(tr ? "tr" : "en"),{});
  // The reader returns to the list that led here, at this model. Only the browser knows that list.
  const [back, lead] = useState(whole);
  useEffect(() => lead(lastList(whole,params.id)), [whole,params.id]);
  const query = page?.query;
  // The currency form comes with an offer, or once another currency was asked for. In the same document it stays, so a later read takes no words from a hand.
  const quoted = !!page && (!!page.offers?.length || !!page.source), [asked, ask] = useState(false), bare = !quoted && !asked;
  useEffect(() => {
    if (quoted) ask(true);
  }, [quoted]);
  // Compared models read their summaries part by part, each part in one row across the columns.
  const told = params.id ? [] : page?.rows.map(row => summary(row,tr)) ?? [], inParts = told.some(Boolean);
  // Where no model on the page has a description, the page keeps the parts that have something to say and leaves out the empty ones.
  const plain = !!page?.rows.every(row => !row.editorial?.length);
  // Beside a maker's price the other model says why it has none.
  const unpriced = plain && !page?.rows.some(row => row.listPrice);
  const ids = page?.rows.map(row => row.variant.id) ?? [];
  // Takes one model out of the comparison. The others stay where they are, and the reader's own choice loses no other model.
  function drop(id: string) {
    if (!page) return;
    const keeps = ids.map(code => code !== id), rest = ids.filter((_,i) => keeps[i]);
    if (chosen.includes(id)) choice.toggle(id);
    if (rest.length < 2) { leave(); location.assign(detailUrl(page.query,rest[0])); return; }
    go(compareUrl(page.query,rest), { ...page, rows:page.rows.filter((_,i) => keeps[i]), readings:page.readings?.filter((_,i) => keeps[i]) } as typeof page);
    // The pressed button left with its model. The one that took its place holds the keyboard.
    document.querySelectorAll<HTMLElement>("article > h2")[Math.min(ids.indexOf(id),rest.length-1)]?.focus({ preventScroll:true });
  }
  const other = tr ? "en" : "tr";
  const languageUrl = !page ? undefined : params.id ? detailUrl({...page.query,lang:other}, params.id) +
    (page.source ? "&sourceCurrency=" + page.source : "") : compareUrl({...page.query,lang:other},ids);
  // The last address that worked serves while the page is lost. A page that never loaded uses its own address.
  const speech = useRef<string | undefined>(initial.ok ? undefined : initial.other);
  if (page) speech.current = languageUrl;
  // One block for a product and a comparison. The shared word leaves two short names, which a 320 pixel phone shows side by side.
  // A screen reader hears the full name of each link, built from the words on the screen, and skips the shared word.
  const [word,ending,...names]=tr ? ["Önizleme"," önizlemesi","Derin araştırma","Asistan"] : ["Preview"," preview","Deep research","Assistant"];
  const previews=page && <div className={c.previews}>
    <span aria-hidden="true">{word}</span>
    {(["research","assistant"] as const).map((area,i) =>
      <a key={area} className={m.inkLink} aria-label={names[i]+ending} href={workspaceUrl(area,page.query,ids)!}>{names[i]}</a>)}
  </div>;
  return <div className={s.site}>
    <Masthead tr={tr} place="catalog" inside page={page?.query} other={speech.current} member={library.signedIn}/>
    {hidden ? <Pending tr={tr}/> : leaving && <div className={c.leaving} ref={under}><Pending tr={tr}/></div>}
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
        {!why?.missing && <button onClick={() => { leave(); location.reload(); }}>{retryName(tr)}</button>}</div>
    </div>}
    {page && <div className={s.wrap + " " + c.detail + (hidden || leaving ? "" : " " + m.ready)} hidden={hidden}>
    <div className={c.utility}>
      <a className={m.backLink} href={back}><Icon name="back" size={16}/>{tr ? "Kataloğa dön" : "Back to catalog"}</a>
      <span>{placeName(page.query,tr)} · {page.query.currency}</span>
    </div>
    {!params.id && <h1>{tr ? "Karşılaştırma" : "Comparison"} <span>({ids.length})</span></h1>}
    {page.synthetic && <p className={c.warning} role="note">{tr ? "Örnek ürün ve fiyat verileri." : "Sample products and prices."}</p>}
    {!params.id && previews}
    <div className={params.id ? s.single+" "+c.product : s.compare} tabIndex={params.id ? undefined : 0} data-told={inParts || undefined}
      role={params.id ? undefined : "region"} aria-label={params.id ? undefined : tr ? "Ürün karşılaştırması" : "Product comparison"}>
    {page.rows.map((row, index) => <article key={row.variant.id}
      className={params.id && !reserved && !hasPhoto && !drawingOf(row.variant.id) ? c.compact : undefined}>
      {params.id ? <h1 tabIndex={-1}><span lang="en">{row.variant.brand}</span> {row.variant.model}</h1> :
        <h2 tabIndex={-1}><span lang="en">{row.variant.brand}</span> {row.variant.model}</h2>}
      {params.id && <Gallery product={row} tr={tr} waits={hidden}/>}
      <div className={c.specifications}>
        {/* A product page opens with its price and its actions, above the list of measures: without a photo the smallest phone
            shows its main button before any scroll. A photo still stands above them.
            A compared model keeps its measures on top: its column is read against the others. */}
        {!params.id && <Specs product={row} tr={tr} beside={page.rows}/>}
        {row.lowestOffer && <div className={c.total}>{tr ? "Teslimat dahil en düşük fiyat" : "Lowest delivered total"} {row.lowestTotal != null && money(row.lowestTotal,row.lowestOffer.currency,tr)} ({label("condition",row.lowestOffer.condition,tr)})
          <div>{tr ? "Kaynak" : "Source"} {row.lowestOffer.url ? <a href={row.lowestOffer.url} rel="noreferrer">{row.lowestOffer.source}</a>
            : row.lowestOffer.source} <LocalTime value={row.lowestOffer.observedAt} tr={tr}/></div>
        </div>}
        {/* A compared model without a price says so where the price of the others stands. */}
        {!params.id && row.lowestTotal == null && <div className={c.total}>{noPrice(tr)}</div>}
        {(!params.id || row.lowestTotal == null) && !unpriced && <ListPrice price={row.listPrice} tr={tr} block={c.total}/>}
        {params.id && <div className={c.offerSummary}>
          {row.lowestTotal == null && <span>{noPrice(tr)}</span>}
          {/* The watch page opens for Premium members only, and the link says so before the press. One span keeps the words in one piece of the link's row.
              A model without an offer has nothing to watch and gets no link. An offer without a total keeps a quiet one, and the comparison leads. */}
          {(row.lowestTotal != null || !!page.offers?.length) &&
          <a className={row.lowestTotal == null ? undefined : c.watch+" "+s.tune} href={workspaceUrl("watches",page.query,[params.id])!}>
            <span>{tr ? "Fiyatı takip et" : "Watch price"} · <span lang={tr ? "en" : undefined}>Premium</span></span></a>}
          {/* The link leads to the list of offers, so it stands only while that list has one. */}
          {!!page.offers?.length && <a href="#offers">{tr ? "Tekliflere git" : "Go to offers"} <Icon name="arrow" size={15}/></a>}
        </div>}
        {/* The bookmark and the comparison choice of a card, under the offers.
            A choice leads on: to the comparison once two are chosen, to the catalog for a second model. */}
        {params.id && <div className={s.controls}>
          <Save library={library} id={params.id} name={row.variant.model} page={page.query} tr={tr}/>
          <Compare lead={row.lowestTotal == null} picked={chosen.includes(params.id)} full={choice.full(params.id)} tr={tr} name={row.variant.model} toggle={() => choice.toggle(params.id!)}/>
          {chosen.includes(params.id) ? chosen.length > 1 ? <a href={compareUrl(page.query,chosen)}>{tr ? "Karşılaştırmayı aç" : "Open comparison"} ({chosen.length})</a> :
            <a href={whole}>{oneMore(tr)}</a> :
            choice.full(params.id) && <Full page={page.query} ids={chosen} tr={tr}/>}
        </div>}
        {/* A refused bookmark says so under the button that was pressed, and comes into view. */}
        {params.id && <LibraryAlert library={library} tr={tr} near/>}
        {/* A price to pay leads with its actions, and the maker's price follows them. */}
        {params.id && row.lowestTotal != null && !unpriced && <ListPrice price={row.listPrice} tr={tr} block={c.total}/>}
        {params.id && <Specs product={row} tr={tr}/>}
      </div>
      {!params.id && <Gallery product={row} tr={tr} waits={hidden}/>}
      {page.readings && <>
        <div className={c.editChoice}>
          <a href={detailUrl(page.query,row.variant.id)}>{tr ? "Ürün ayrıntıları" : "Product details"}</a>
          <button type="button" aria-label={(tr ? "Kaldır " : "Remove ") + row.variant.brand + " " + row.variant.model}
            onClick={() => drop(row.variant.id)}>{tr ? "Kaldır" : "Remove"}<Icon name="close" size={15}/></button>
        </div>
      </>}
      {/* The place of a missing summary says so, level with the first part of the others. */}
      {told[index] ?? (inParts && !row.editorial?.length && <p className={c.reading}>{tr ? "Açıklama yok." : "No description."}</p>)}
      <div>
      {page.readings && !(plain && page.readings.every(rows => rows?.length === 0)) && <>
        <h3>{tr ? "Ölçümler" : "Measurements"}</h3>
        {!page.readings[index] ? <p>{tr ? "Ölçümler alınamadı." : "Measurements unavailable."}</p> :
          !page.readings[index]?.length ? <p>{tr ? "Ölçüm yok." : "No measurements."}</p> :
          page.readings[index]?.map((field,i) => <Measurement key={i} field={field} tr={tr} />)}
      </>}
      {!params.id && <Beside product={row} tr={tr} level={!plain}/>}
      {row.compatibility?.results.map((test,i) => <p key={i}>
        {test.feature} {test.supported ? tr ? "Destekleniyor" : "Supported on" : tr ? "Desteklenmiyor" : "Unavailable on"} {Object.values(test.setup).join(" / ")}
        <br />{tr ? "Kaynaklar" : "Sources"} {test.proofs.map(p => <a key={p.digest} href={p.url} rel="noreferrer"> {p.source} {p.license}</a>)}
      </p>)}
      {params.id && <div className={c.folds}>
        <Story product={row} tr={tr}/>
        <VideoReview tr={tr} clip={row.reviewVideo}
          key={row.reviewVideo && [row.variant.id,row.reviewVideo.market,row.reviewVideo.revision,row.reviewVideo.videoId,
            row.reviewVideo.checkedAt].join(":")}/>
        <Comments key={params.id} product={params.id} drafts={drafts} reader={library} tr={tr} waits={hidden}/>
      </div>}
      </div>
    </article>)}
    </div>
    {params.id && previews}
    {page.offers !== undefined && <>
      {!(plain && bare && page.offers) && <section className={bare ? c.noReadings : undefined}>
          <h2 id="offers" tabIndex={-1}>{tr ? "Satış teklifleri" : "Offers"}</h2>
          {!bare && <form method="get" className={c.links} onSubmit={leave}>
            {(["market","shipTo","currency"] as const).map(key => <input type="hidden" key={key} name={key} value={page.query[key]}/>)}
            <label>{tr ? "Teklif para birimi" : "Offer currency"}
              <input required name="sourceCurrency" pattern="[A-Z]{3}" maxLength={3} defaultValue={page.source || page.query.currency}/>
            </label>
            <button className={s.primary}>{tr ? "Teklifleri getir" : "View offers"}</button>
          </form>}
          {page.source && page.source !== page.query.currency && <p>{tr ? "Kur tahminleri fiyat takibinde kullanılmaz." : "Price watches exclude currency estimates."}</p>}
          {!page.offers ? <p role="status">{tr ? "Teklifler alınamadı." : "Offers unavailable."}</p> : !page.offers.length ? <p>{bare && page.rows[0].lowestTotal == null ? noStore(tr) : noOffers(page.source || page.query.currency,tr)}</p> :
          page.offers.map(({ source, section, quote, total, estimate, alertEligible }, i) => {
            const unknown = tr ? "belirtilmemiş" : "not stated";
            const fee = (amount?: number | null) => amount == null ? unknown : money(amount,quote.destination.currency,tr);
            return <p className={c.offer} key={i}>
            <strong>{money(quote.price,quote.destination.currency,tr)}</strong> · {total === null ? tr ? "Teslimat bedeli belirsiz" : "Delivery total unknown" :
              (tr ? "Teslimat dahil " : "Delivered total ") + money(total,quote.destination.currency,tr)}
            {/* The estimate has its own line under the price line, with the rate that made it. It converts the delivered total, or the price alone when no total is known. */}
            {estimate && <><br/>{estimate.rate ? <>
              {(estimate.total != null ? tr ? "Tahmini " : "Estimated " : tr ? "Tahmini fiyat " : "Estimated price ") +
                money(estimate.total ?? estimate.price!,estimate.currency,tr) + (tr ? " · Kur " : " · Rate ")}
              <a href={estimate.rate.url} rel="noreferrer">{estimate.rate.source} <LocalTime value={estimate.rate.publishedAt} tr={tr}/></a>
            </> : tr ? "Kur bilgisi yok" : "Conversion unavailable"}</>}
            <br/>{label("condition", quote.condition ?? "unknown", tr)} · {tr ? {local:"Yerel",import:"İthal",other:"Diğer"}[section] :
              {local:"Local",import:"Import",other:"Other"}[section]} · {placeName(quote.destination,tr)} · <LocalTime value={quote.observedAt} tr={tr}/>
            <br/>{tr ? "Stok" : "Stock"} {quote.stock ?? unknown} · {tr ? "Kargo" : "Shipping"} {fee(quote.shipping)} · {tr ? "Vergi" : "Tax"} {fee(quote.tax)}
            <br/>{quote.deliveryConfirmed ? (tr ? "Teslimat doğrulandı" : "Delivery confirmed") : (tr ? "Teslimat teyitsiz" : "Delivery unconfirmed")}
            {" · "}{alertEligible ? (tr ? "Takibe uygun" : "Watch eligible") : (tr ? "Takibe uygun değil" : "Not watch eligible")}
            <br />{tr ? "Kaynak" : "Source"} {quote.url ? <a href={quote.url} rel="noreferrer">{source} {tr ? "ürün sayfası" : "product page"}</a> : source}
            </p>;
          })}
      </section>}
      {!(plain && page.measurements?.length === 0) && <section className={page.measurements?.length===0 ? c.noReadings : undefined}><h2>{tr ? "Ölçümler" : "Measurements"}</h2>
      {!page.measurements ? <p role="status">{tr ? "Ölçümler alınamadı." : "Measurements unavailable."}</p> :
        !page.measurements.length ? <p>{tr ? "Ölçüm yok." : "No measurements."}</p> : page.measurements.map((field,i) =>
          <Measurement key={i} field={field} tr={tr}/>)}
      </section>}
    </>}
    </div>}
  </div>;
}

function Measurement({ field, tr }: { field: Field; tr: boolean }) {
  const { curve, unit, kind } = field.value;
  if (!curve) return null;
  const samples = curve.points;
  const values = samples.map(p => p.value);
  const low = Math.min(...values), high = Math.max(...values);
  const first = samples[0].hz, last = samples.at(-1)!.hz;
  const start = Math.log(first), end = Math.log(last);
  // The curve fills its box: both axes end in the corners, where their values stand. Equal values run along the top, under their one value.
  const points = samples.map(p => {
    const x = 1 + 598 * (Math.log(p.hz)-start) / (end-start);
    const y = 179 - 178 * (high === low ? 1 : (p.value-low) / (high-low));
    return x.toFixed(2) + "," + y.toFixed(2);
  });
  const ends = tr ? `${first} Hz ile ${last} Hz arası, en düşük ${low} ${unit}, en yüksek ${high} ${unit}` :
    `${first} Hz to ${last} Hz, lowest ${low} ${unit}, highest ${high} ${unit}`;
  return <section className={s.curve}>
    <h3>{kind} · {curve.channel}</h3>
    {/* The axes carry only the ends of the measured data: the highest value above the upright axis, the lowest under it, then the first and the last frequency.
        The lines stack, so a narrow column of a comparison holds them. The name of the picture says the same four values, and a screen reader skips the labels. */}
    <div aria-hidden="true">{high} {unit}</div>
    <svg viewBox="0 0 600 180" role="img" aria-label={kind + " · " + curve.rig + " · " + ends}>
      <path d="M1 1V179H599 M1 90H599" fill="none" stroke="var(--line)"/>
      <polyline points={points.join(" ")} fill="none" stroke="var(--signal)" strokeWidth="2" strokeLinejoin="round"/>
    </svg>
    {low !== high && <div aria-hidden="true">{low} {unit}</div>}
    <div className={s.ends} aria-hidden="true"><span>{first} Hz</span> <span>{last} Hz</span></div>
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
