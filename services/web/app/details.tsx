import { data, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { catalog, CatalogError, parsePage, publicQuery } from "./catalog";

export async function loader({ params, request }: LoaderFunctionArgs) {
  const { lang, id } = params;
  const search = new URL(request.url).searchParams;
  try {
    const ids = search.getAll("id");
    if (!id) search.delete("id");
    const sources = search.getAll("sourceCurrency");
    if (id) search.delete("sourceCurrency");
    if (sources.length > 1 || (sources.length && !/^[A-Z]{3}$/.test(sources[0])) ||
        [...search.keys()].some(k => !["market", "shipTo", "currency"].includes(k)))
      throw new CatalogError(400);
    const query = parsePage(lang ?? "", search);
    const client = catalog(process.env.BFF_ORIGIN ?? "");
    const back = "/" + lang + "/catalog?" + publicQuery(query);
    if (!id) {
      const comparison = await client.compare(query, ids, request.signal);
      return { ok: true as const, rows: comparison.data!, back };
    }
    const context = { ...query, sourceCurrency: sources[0] };
    const [detail, offers, prices, measurements] = await Promise.all([
      client.product(query, id, request.signal), client.prices(context, id, false, request.signal),
      client.prices(context, id, true, request.signal), client.measurements(query, id, request.signal)
    ]);
    if ([offers, prices, measurements].some(item => item.publicationVersion !== detail.publicationVersion ||
        item.rightsVersion !== detail.rightsVersion)) throw new CatalogError(409);
    return { ok: true as const, rows: [detail.data!], back, offers: offers.data!,
      prices: prices.data!, measurements: measurements.data! };
  } catch (error) {
    request.signal.throwIfAborted();
    const status = error instanceof CatalogError ? error.status : 503;
    return data({ ok: false as const }, { status: status === 422 ? 400 : [400,404,409].includes(status) ? status : 503 });
  }
}

export default function Details() {
  const page = useLoaderData<typeof loader>();
  if (!page.ok) return <p role="alert">Product data unavailable.</p>;
  return <>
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
      {row.photo && <figure>
        <img src={row.photo.url} alt={row.variant.model} width={row.photo.width} height={row.photo.height} />
        <figcaption>{row.photo.kind === "enhanced" ? "Enhanced" : "Original"} {row.photo.original.width} x {row.photo.original.height}
          {" "}<a href={row.photo.source} rel="noreferrer">{row.photo.credit}</a>{" "}
          <a href={row.photo.license} rel="noreferrer">License</a>
        </figcaption>
      </figure>}
    </article>)}
    {page.offers && page.prices && page.measurements && <>
      {([["Offers", page.offers], ["Price history", page.prices]] as const).map(([title, rows]) =>
        <section key={title}>
          <h2>{title}</h2>
          {rows.map(({ source, section, quote, total, estimate }, i) => <p key={i}>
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
      {page.measurements.map(({value, proofs}, i) => <p key={i}>
        {value.kind} {value.unit} {value.curve?.rig} {value.curve?.channel} {value.curve?.points.length}
        {proofs.map(proof => <a key={proof.digest} href={proof.url} rel="noreferrer"> {proof.source} {proof.license}</a>)}
      </p>)}
    </>}
  </>;
}
