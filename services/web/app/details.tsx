import { useState } from "react";
import type { components } from "./catalog.generated";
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

function Photograph({ photo, model }: { photo: NonNullable<components["schemas"]["Product"]["photo"]>; model: string }) {
  // A new authorized read can retry the same URL after a temporary delivery error.
  const [failed, setFailed] = useState<typeof photo>();
  if (failed === photo) return null;
  return <figure>
    <img onError={() => setFailed(photo)} src={photo.url} alt={model} width={photo.width} height={photo.height} />
    <figcaption>{photo.kind === "enhanced" ? "Enhanced" : "Original"} {photo.original.width} x {photo.original.height}
      {" "}<a href={photo.source} rel="noreferrer">{photo.credit}</a>{" "}
      <a href={photo.license} rel="noreferrer">License</a>
    </figcaption>
  </figure>;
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
      {row.lowestTotal != null && <p>Lowest delivered total {row.lowestTotal}</p>}
      {row.editorial?.map(item => <p key={item.digest}>
        {item.body} <a href={item.url} rel="noreferrer">{item.source} {item.license}</a>
      </p>)}
      {row.reviews?.map(review => <p key={review.url}>
        {review.category} <a href={review.url} rel="noreferrer">{review.source} {review.license}</a>
      </p>)}
      {row.fields?.map(({value,proofs},i) => <p key={i}>
        {value.kind} {value.label ?? value.number} {value.unit}
        {proofs.map(p => <a key={p.digest} href={p.url} rel="noreferrer"> {p.source} {p.license}</a>)}
      </p>)}
      {row.compatibility?.results.map((test,i) => <p key={i}>
        {test.feature} {test.supported ? "Supported on" : "Unavailable on"} {Object.values(test.setup).join(" / ")}
        {test.proofs.map(p => <a key={p.digest} href={p.url} rel="noreferrer"> {p.source} {p.license}</a>)}
      </p>)}
      {row.photo && !hidden && <Photograph photo={row.photo} model={row.variant.model} />}
    </article>)}
    {page.offers !== undefined && <>
      {([["Offers", page.offers], ["Price history", page.prices]] as const).map(([title, rows]) =>
        <section key={title}>
          <h2>{title}</h2>
          {!rows ? <p role="status">{title} unavailable.</p> : !rows.length ? <p>No results.</p> :
          rows.map(({ source, section, quote, total, estimate }, i) => <p key={i}>
            {source} {section} {quote.destination.market} / {quote.destination.shipTo} {quote.observedAt}{" "}
            {quote.price} {quote.destination.currency}{" "}
            {total === null ? "Delivery total unknown" : "Delivered total " + total + " " + quote.destination.currency}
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
        {proofs.map(proof => <a key={proof.digest} href={proof.url} rel="noreferrer"> {proof.source} {proof.license}</a>)}
      </p>)}
    </>}
  </div>;
}
