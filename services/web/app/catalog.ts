import createClient from "openapi-fetch";
import type { paths, components, operations } from "./catalog.generated";

type Context = components["schemas"]["Envelope"]["context"];
type Page = operations["listProducts"]["parameters"]["query"] & { q?: string };
type Envelope = components["schemas"]["Envelope"];

export class CatalogError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Catalog request failed");
    this.status = status;
  }
}

function check(ok: unknown, status = 502): asserts ok {
  if (!ok) throw new CatalogError(status);
}

export function parsePage(lang: string, params: URLSearchParams): Page {
  check(lang === "tr" || lang === "en", 400);
  const page: Record<string, unknown> = { lang };
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    check(values.length <= 16 && values.every(v => v.trim() && v.length <= (key === "after" ? 1024 : 100)), 400);
    if (["form", "brand", "driver", "enclosure"].includes(key)) {
      page[key] = values;
      continue;
    }
    check(values.length === 1, 400);
    const value = values[0];
    switch (key) {
      case "shipTo": case "market": case "currency":
        check((key === "currency" ? /^[A-Za-z]{3}$/ : /^[A-Za-z]{2}$/).test(value), 400);
        page[key] = value.toUpperCase();
        break;
      case "q": case "after": page[key] = value; break;
      case "sort": check(value === "name" || value === "price-asc", 400); page.sort = value; break;
      case "inStock": check(value === "true" || value === "false", 400); page.inStock = value === "true"; break;
      case "limit": case "maxTotal": case "maxWeight":
        check(/^\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value)), 400);
        if (key === "limit") check(Number.isInteger(+value) && +value >= 1 && +value <= 50, 400);
        page[key] = Number(value);
        break;
      default: throw new CatalogError(400);
    }
  }
  check(page.market && page.shipTo && page.currency, 400);
  return page as Page;
}

function productId(value: unknown) {
  check(typeof value === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,79}$/.test(value), 400);
  return value;
}

function products(rows: unknown, ids?: string[]) {
  check(Array.isArray(rows) && (!ids || rows.length === ids.length));
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const variant = row?.variant;
    check(typeof variant?.id === "string" && variant.id && !seen.has(variant.id) &&
      (!ids || ids[index] === variant.id) && typeof variant.brand === "string" && typeof variant.model === "string" &&
      (row.lowestTotal === null || (Number.isFinite(row.lowestTotal) && row.lowestTotal >= 0)));
    seen.add(variant.id);
  }
}

export function catalog(origin: string, send: typeof fetch = fetch) {
  const url = new URL(origin);
  check(url.protocol === "https:" && url.origin === origin, 503);
  const client = createClient<paths>({ baseUrl: url.origin + "/api/v1",
    credentials: "omit", redirect: "error", cache: "no-store",
    fetch: request => send(request) });

  async function result<T extends Envelope & { data?: unknown }>(
    pending: Promise<{ response: Response; data?: T }>, expected: Context) {
    const { data, response } = await pending;
    check(response.status === 200, response.status);
    check(data && response.headers.get("content-type")?.split(";")[0] === "application/json");
    check(data.context?.market === expected.market && data.context.shipTo === expected.shipTo &&
      data.context.currency === expected.currency && data.context.lang === expected.lang &&
      (data.context.sourceCurrency ?? expected.currency) === (expected.sourceCurrency ?? expected.currency));
    check(typeof data.synthetic === "boolean" && Number.isSafeInteger(data.publicationVersion) &&
      data.publicationVersion > 0 && Number.isSafeInteger(data.rightsVersion) && data.rightsVersion > 0 &&
      typeof data.asOf === "string" && Number.isFinite(Date.parse(data.asOf)) &&
      (data.nextCursor == null || (typeof data.nextCursor === "string" && data.nextCursor.length > 0 &&
      data.nextCursor.length <= 1024)) && data.data != null);
    return data;
  }

  const options = (signal: AbortSignal) => ({ signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
  function base(query: Page | Context): Context {
    const { market, shipTo, lang, currency } = query;
    check(lang === "tr" || lang === "en", 400);
    return { market, shipTo, lang, currency };
  }
  return {
    async browse(query: Page, signal: AbortSignal) {
      const request = query.q
        ? client.GET("/search", { ...options(signal), params: { query: { ...query, q: query.q } } })
        : client.GET("/products", { ...options(signal), params: { query } });
      const page = await result(request, base(query));
      signal.throwIfAborted();
      products(page.data);
      check(!query.after || page.nextCursor !== query.after);
      return page;
    },
    async compare(context: Context, ids: string[], signal: AbortSignal) {
      check(ids.length >= 2 && ids.length <= 5 && new Set(ids).size === ids.length, 422);
      const query = base(context);
      const page = await result(client.POST("/comparisons", { ...options(signal),
        params: { query }, body: { ids: ids.map(productId) } }), query);
      products(page.data, ids);
      return page;
    },
    async product(context: Context, id: string, signal: AbortSignal) {
      const query = base(context);
      const page = await result(client.GET("/products/{id}", { ...options(signal),
        params: { query, path: { id: productId(id) } } }), query);
      products([page.data], [id]);
      return page;
    },
    async filters(context: Context, signal: AbortSignal) {
      const query = base(context);
      const page = await result(client.GET("/filters", { ...options(signal), params: { query } }), query);
      check([page.data?.brands, page.data?.forms].every(x => Array.isArray(x) && x.every(v => typeof v === "string")));
      return page;
    },
    async measurements(context: Context, id: string, signal: AbortSignal) {
      const query = base(context);
      const page = await result(client.GET("/products/{id}/measurements", { ...options(signal),
        params: { query, path: { id: productId(id) } } }), query);
      check(Array.isArray(page.data));
      return page;
    },
    async prices(context: Context, id: string, history: boolean, signal: AbortSignal) {
      const path = history ? "/products/{id}/price-history" : "/products/{id}/offers";
      const query = { ...base(context), sourceCurrency: context.sourceCurrency };
      const page = await result(client.GET(path, { ...options(signal),
        params: { query, path: { id: productId(id) } } }), query);
      check(Array.isArray(page.data));
      const amount = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;
      for (const offer of page.data) {
        const quote = offer?.quote;
        check(quote?.variantId === id && quote.destination?.market === query.market &&
          quote.destination.shipTo === query.shipTo &&
          quote.destination.currency === (query.sourceCurrency ?? query.currency));
        check(amount(quote.price) && (quote.shipping === null || amount(quote.shipping)) &&
          (quote.tax === null || amount(quote.tax)) && typeof quote.deliveryConfirmed === "boolean");
        if (!quote.deliveryConfirmed || quote.shipping === null || quote.tax === null) check(offer.total === null);
        else {
          const sum = quote.price + quote.shipping + quote.tax;
          check(offer.total !== null && amount(offer.total) && Number.isFinite(sum) &&
            Math.abs(offer.total - sum) <= 4 * Number.EPSILON * Math.max(1, sum));
        }
      }
      return page;
    }
  };
}
