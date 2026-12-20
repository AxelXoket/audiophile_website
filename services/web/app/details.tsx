import { useState } from "react";
import type { components } from "./catalog.generated";
import { ModelSources, Photograph } from "./Photograph";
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
  const [detail, offers, prices, measurements] = await Promise.all([
    client.product(query, id, signal),
    optionalSection(client.prices(context, id, false, signal)),
    optionalSection(client.prices(context, id, true, signal)),
    optionalSection(client.measurements(query, id, signal))
  ]);
  signal.throwIfAborted();
  const remaining = displayTime(detail, offers, prices, measurements);
  return { ok: true as const, rows: [detail.data!], back, remaining,
    offers: offers?.data ?? null, prices: prices?.data ?? null, measurements: measurements?.data ?? null };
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
  if (!page) return <p role="alert">Product data unavailable.</p>;
  return <div hidden={hidden}>
    <a href={page.back}>Catalog</a>
    {page.rows.map(row => <article key={row.variant.id}>
      <h1>{row.variant.brand} {row.variant.model}</h1>
      <p>{row.formLabel}</p>
      <p>Catalog ID {row.variant.id}</p>
      <ModelSources sources={row.identitySources} />
      {params.id && !hidden && !row.reviewVideo && <p>No verified video review available.</p>}
      {params.id && !hidden && row.reviewVideo && <ReviewPlayer
        key={[row.variant.id,row.reviewVideo.market,row.reviewVideo.revision,row.reviewVideo.videoId,
          row.reviewVideo.checkedAt].join(":")} clip={row.reviewVideo} />}
      {row.lowestOffer && <div>Lowest delivered total {row.lowestTotal} {row.lowestOffer.currency} ({row.lowestOffer.condition})
        <div>Source {row.lowestOffer.url ? <a href={row.lowestOffer.url} rel="noreferrer">{row.lowestOffer.source}</a>
          : row.lowestOffer.source} {row.lowestOffer.observedAt}</div>
      </div>}
      {row.editorial?.map(item => <p key={item.digest}>
        {item.body}<br />Source <a href={item.url} rel="noreferrer">{item.source} {item.license}</a>
      </p>)}
      {row.reviews?.map(review => <p key={review.url}>
        {review.category}<br />Source <a href={review.url} rel="noreferrer">{review.source} {review.license}</a>
      </p>)}
      {row.fields?.map(({value,proofs},i) => <p key={i}>
        {value.kind} {value.label ?? value.number} {value.unit}
        <br />Sources {proofs.map(p => <a key={p.digest} href={p.url} rel="noreferrer"> {p.source} {p.license}</a>)}
      </p>)}
      {row.compatibility?.results.map((test,i) => <p key={i}>
        {test.feature} {test.supported ? "Supported on" : "Unavailable on"} {Object.values(test.setup).join(" / ")}
        <br />Sources {test.proofs.map(p => <a key={p.digest} href={p.url} rel="noreferrer"> {p.source} {p.license}</a>)}
      </p>)}
      {row.photo && !hidden && <Photograph photo={row.photo} model={row.variant.model} compare={!params.id} />}
      {params.id && !hidden && row.gallery?.length ? <details>
        <summary>More product photos</summary>
        {row.gallery.map((photo,index) => photo &&
          <Photograph key={photo.url} photo={photo} model={row.variant.model + " view " + (index + 2)} />)}
      </details> : null}
    </article>)}
    {page.offers !== undefined && <>
      {([["Offers", page.offers], ["Price history", page.prices]] as const).map(([title, rows]) =>
        <section key={title}>
          <h2>{title}</h2>
          {!rows ? <p role="status">{title} unavailable.</p> : !rows.length ? <p>No results.</p> :
          rows.map(({ source, section, quote, total, estimate }, i) => <p key={i}>
            {quote.condition ?? "unknown"} {section} {quote.destination.market} / {quote.destination.shipTo} {quote.observedAt}{" "}
            {quote.price} {quote.destination.currency}{" "}
            {total === null ? "Delivery total unknown" : "Delivered total " + total + " " + quote.destination.currency}
            <br />Source {quote.url ? <a href={quote.url} rel="noreferrer">{source} product page</a> : source}
            {estimate && (estimate.rate && estimate.total != null ? <>
              {" Estimated " + estimate.total + " " + estimate.currency + " "}
              <a href={estimate.rate.url} rel="noreferrer">{estimate.rate.source} {estimate.rate.publishedAt}</a>
            </> : " Conversion unavailable")}
          </p>)}
        </section>)}
      <h2>Measurements</h2>
      {!page.measurements ? <p role="status">Measurements unavailable.</p> :
        !page.measurements.length ? <p>No results.</p> : page.measurements.map(({value, proofs}, i) => <p key={i}>
        {value.kind} {value.unit} {value.curve?.rig} {value.curve?.channel} {value.curve?.points.length}
        <br />Sources {proofs.map(proof => <a key={proof.digest} href={proof.url} rel="noreferrer"> {proof.source} {proof.license}</a>)}
      </p>)}
    </>}
    {params.id && !hidden && <Comments key={params.id} product={params.id} />}
  </div>;
}

type Clip = NonNullable<components["schemas"]["Product"]["reviewVideo"]>;
function ReviewPlayer({ clip }: { clip: Clip }) {
  const [open, play] = useState(false);
  return <section aria-label="Video review">
    <h2>Video review</h2>
    <p>{clip.channel} ({clip.lang}) <time dateTime={clip.publishedAt}>{clip.publishedAt.slice(0,10)}</time></p>
    <p>Review method {clip.method}. Disclosure {clip.disclosure}.</p>
    <p>Video approval expires <time dateTime={clip.expiresAt}>{clip.expiresAt}</time>.</p>
    <p>Opening the player connects your browser to YouTube.</p>
    <button type="button" aria-expanded={open} onClick={() => play(!open)}>
      {open ? "Close player" : "Open video review"}
    </button>
    {open && <iframe title={"Review by " + clip.channel} width="100%" height="270"
      src={"https://www.youtube-nocookie.com/embed/" + clip.videoId}
      referrerPolicy="strict-origin-when-cross-origin" allow="encrypted-media; picture-in-picture" allowFullScreen />}
    {open && <p>If playback fails, try the source below.</p>}
    <p>Source <a href={"https://www.youtube.com/watch?v=" + clip.videoId} rel="noreferrer">
      {clip.channel} on YouTube</a></p>
  </section>;
}
