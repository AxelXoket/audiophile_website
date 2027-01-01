import { frameGeometry } from "./frame.ts";
import { connectorLabel, isConnection } from "./connections.ts";
import { address, either, exact, validDate } from "./account.ts";
import createClient from "openapi-fetch";
import type { paths, components, operations } from "./catalog.generated";

export type Context = components["schemas"]["Envelope"]["context"];
export type Page = operations["listProducts"]["parameters"]["query"] & { q?: string; lang: "en" | "tr" };
type Envelope = components["schemas"]["Envelope"];

export class CatalogError extends Error {
  readonly status: number;
  constructor(status: number, cause?: unknown) {
    super("Catalog request failed", { cause });
    this.status = status;
  }
}

// Only a service interruption may be isolated from a verified product.
class Interrupted extends CatalogError {}

export async function optionalSection<T>(pending: Promise<T>): Promise<T | null> {
  try { return await pending; }
  catch (error) {
    if (error instanceof Interrupted) return null;
    throw error;
  }
}

// Date.parse truncates sub-millisecond digits. Round a duration down only
// after comparing the remainders, including when the UTC offsets differ.
function millisecondsLeft(end: string, start: string) {
  const remainder = (iso: string) => (/\.(\d+)/.exec(iso)?.[1] ?? "").slice(3).replace(/0+$/, "");
  const duration = Date.parse(end) - Date.parse(start);
  return remainder(end) < remainder(start) ? duration - 1 : duration;
}

/** The first moment of a day in UTC, or nothing when the value names no day. */
const dawn = (day: unknown) => typeof day === "string" && validDate(day + "T00:00:00Z") && day + "T00:00:00Z";

/** The state of the catalog that an answer comes from. It changes with every publication and with every right that ends. */
export const snapshotOf = (page: Envelope) => page.rightsVersion + ":" + page.publicationVersion;

export function displayTime(primary: Envelope, ...parts: (Envelope | null)[]) {
  let time = millisecondsLeft(primary.displayUntil, primary.asOf);
  for (const part of parts) {
    if (!part) continue;
    check(part.synthetic === primary.synthetic && part.rightsVersion === primary.rightsVersion &&
      part.publicationVersion === primary.publicationVersion, 409);
    time = Math.min(time, millisecondsLeft(part.displayUntil, part.asOf));
  }
  return time;
}

export function matchedReadings(product: Pick<components["schemas"]["Product"],"fields" | "compatibility" | "editorial" | "reviews" | "opinions" | "reviewVideo">,
  readings: components["schemas"]["PublishedField"][] | null) {
  if (!readings?.length) return readings;
  const anchor = readings[0].value.revision;
  if (!anchor || readings.some(field => field.value.revision !== anchor) ||
      product.fields?.some(field => field.value.revision !== anchor) ||
      (product.compatibility != null && product.compatibility.revision !== anchor) ||
      (product.reviewVideo != null && product.reviewVideo.revision !== anchor) ||
      product.editorial?.some(text => text.revision !== anchor) ||
      product.reviews?.some(review => review.revision !== anchor) ||
      product.opinions?.some(group => group.revision !== anchor))
    throw new CatalogError(409);
  return readings;
}

function check(ok: unknown, status = 502): asserts ok {
  if (!ok) throw new CatalogError(status);
}

/** The most models one answer may hold, and the most values one filter may name, as the contract says. */
const pageLimit = 50;
export const valueLimit = 16;

export function parsePage(lang: string, params: URLSearchParams): Page {
  check(lang === "tr" || lang === "en", 400);
  const page: Record<string, unknown> = { lang };
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    // A form that is sent before the page has started also sends a search without words.
    if (key === "q" && values.length === 1 && !values[0].trim()) continue;
    check(values.length <= valueLimit && values.every(v => v.trim() && v.length <= (key === "after" ? 1024 : 100)), 400);
    if (["form", "brand", "driver", "enclosure", "connection"].includes(key)) {
      page[key] = [...new Set(values.map(value => value.trim().toLowerCase()))].sort();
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
        check(/^\d+(\.\d+)?$/.test(value) && +value > 0 && +value <= 1e9, 400);
        if (key === "limit") check(/^\d+$/.test(value) && Number.isInteger(+value) && +value >= 1 && +value <= pageLimit, 400);
        page[key] = Number(value);
        break;
      case "page":
        // The first page has one address, without its number. A page behind a cursor has no number.
        check(/^\d+$/.test(value) && +value >= 1 && +value <= 1e6 && !params.has("after"), 400);
        if (+value > 1) page.page = +value;
        break;
      default: throw new CatalogError(400);
    }
  }
  check(page.market && page.shipTo && page.currency, 400);
  return ordered(page) as Page;
}

function ordered<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) as T;
}

export function publicQuery(query: Page) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(ordered(query))) {
    if (key === "lang" || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) params.append(key, String(item));
  }
  return params.toString();
}

export function productId(value: unknown) {
  check(typeof value === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,79}$/.test(value), 400);
  return value;
}

export function secureLink(value: unknown) {
  const url = typeof value === "string" && value.startsWith("https://") ? address(value) : null;
  return !!url && !url.username && !url.password;
}

function photoEntry(photo: NonNullable<components["schemas"]["Product"]["photo"]>, id: string) {
  const original = photo.original;
  check(original && typeof photo.url === "string" && photo.url.startsWith("/media/products/" + id + "/") &&
    /^\/media\/products\/[a-z0-9-]+\/[a-f0-9]{64}\.jpg$/.test(photo.url) &&
    secureLink(photo.source) && secureLink(photo.license) && typeof photo.credit === "string" && photo.credit.trim() &&
    /^[a-f0-9]{64}$/.test(original.sha256) &&
    [original.width, original.height, photo.width, photo.height].every(x => Number.isSafeInteger(x) && x > 0));
  if (photo.mask !== undefined) check(frameGeometry(photo));
  if (photo.kind === "original") {
    check(photo.processing == null && photo.width === original.width && photo.height === original.height &&
      photo.url.endsWith("/" + original.sha256 + ".jpg"));
  } else {
    const scale = Math.min(2, 4096 / Math.max(original.width, original.height),
      Math.max(1920 / Math.max(original.width, original.height), 1080 / Math.min(original.width, original.height)));
    check(!photo.url.endsWith("/" + original.sha256 + ".jpg") &&
      Math.abs(original.width * scale - photo.width) <= 0.5 && Math.abs(original.height * scale - photo.height) <= 0.5);
    check(photo.kind === "enhanced" && photo.processing === "soft-luma-v1" &&
      (Math.min(original.width, original.height) < 1080 || Math.max(original.width, original.height) < 1920));
  }
}

function liveLink(row: {source: string; license: string; url: string; expiresAt: string}, displayUntil: string) {
  check(row && secureLink(row.url) && typeof row.source === "string" && row.source.trim() &&
    typeof row.license === "string" && row.license.trim() && validDate(row.expiresAt) &&
    millisecondsLeft(row.expiresAt, displayUntil) >= 0);
}

export function condition(value: unknown) {
  return typeof value === "string" && ["new","used","refurbished","open-box","demo","damaged","unknown"].includes(value);
}

function products(rows: unknown, envelope: Envelope, ids?: string[]) {
  check(Array.isArray(rows) && (!ids || rows.length === ids.length));
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const variant = row?.variant;
    check(typeof variant?.id === "string" && variant.id && !seen.has(variant.id) &&
      (!ids || ids[index] === variant.id) && typeof variant.brand === "string" && typeof variant.model === "string" &&
      (row.lowestTotal === null || (Number.isFinite(row.lowestTotal) && row.lowestTotal >= 0)));
    const product: components["schemas"]["Product"] = row;
    check(Array.isArray(product.fields ?? []) && Array.isArray(product.editorial ?? []) &&
      Array.isArray(product.reviews ?? []) && Array.isArray(product.opinions ?? []));
    const clip = product.reviewVideo;
    if (clip !== undefined) {
      check(ids?.length === 1 && exact(clip, ["variantId","revision","market","videoId","channel","lang",
        "publishedAt","checkedAt","expiresAt","method","disclosure"]) &&
        clip.variantId === variant.id && clip.market === envelope.context.market &&
        typeof clip.revision === "string" && /^[a-zA-Z0-9_.-]{1,96}$/.test(clip.revision) &&
        typeof clip.videoId === "string" && /^[a-zA-Z0-9_-]{11}$/.test(clip.videoId) &&
        typeof clip.channel === "string" && clip.channel.trim() && [...clip.channel].length <= 100 &&
        typeof clip.lang === "string" && /^[a-z]{2}$/.test(clip.lang) &&
        ["listening","measurement","comparison"].includes(clip.method) &&
        ["independent","sample","affiliate","sponsored","unknown"].includes(clip.disclosure) &&
        validDate(clip.publishedAt) && validDate(clip.checkedAt) && validDate(clip.expiresAt) &&
        millisecondsLeft(clip.checkedAt,clip.publishedAt) >= 0 &&
        millisecondsLeft(envelope.asOf,clip.checkedAt) >= 0 &&
        millisecondsLeft(clip.expiresAt,envelope.displayUntil) >= 0 &&
        millisecondsLeft(clip.expiresAt,clip.checkedAt) <= 7 * 86400000);
    }
    if (product.identitySources !== undefined) {
      check(Array.isArray(product.identitySources));
      const labels = new Set();
      for (const item of product.identitySources) {
        check(item?.variantId === variant.id && typeof item.manufacturer === "boolean" &&
          typeof item.source === "string" && item.source.trim() && !labels.has(item.source) &&
          (item.url == null || secureLink(item.url)) &&
          validDate(item.checkedAt) && millisecondsLeft(envelope.asOf,item.checkedAt) >= 0 &&
          validDate(item.expiresAt) && millisecondsLeft(item.expiresAt,envelope.displayUntil) >= 0);
        labels.add(item.source);
      }
    }
    if (product.lowestOffer) {
      const entry = product.lowestOffer;
      check(row.lowestTotal != null && typeof entry.source === "string" && entry.source.trim() &&
        validDate(entry.observedAt) && entry.currency === (envelope.context.sourceCurrency ?? envelope.context.currency) &&
        (entry.url == null || secureLink(entry.url)) && condition(entry.condition));
    }
    // An older service sends no list price at all.
    const price = product.listPrice;
    if (price != null)
      check(typeof price.country === "string" && /^[A-Z]{2}$/.test(price.country) &&
        // Without an amount the status says why.
        (price.amount === null ? price.currency === null && price.taxIncluded === null && (price.status === "discontinued" || price.status === "unpublished") :
          Number.isFinite(price.amount) && price.amount > 0 && typeof price.currency === "string" && /^[A-Z]{3}$/.test(price.currency) &&
          (price.taxIncluded === null || typeof price.taxIncluded === "boolean") &&
          [null,"available","out-of-stock","discontinued"].includes(price.status)) && typeof price.seller === "string" && price.seller.trim() &&
        secureLink(price.url) && dawn(price.seen));
    if (product.photo != null) photoEntry(product.photo, variant.id);
    if (product.gallery !== undefined) {
      check(product.photo && Array.isArray(product.gallery) && product.gallery.length <= 8);
      const files = new Set([product.photo.original.sha256]);
      for (const angle of product.gallery) {
        check(angle && angle.mask === undefined);
        photoEntry(angle,variant.id);
        check(!files.has(angle.original.sha256));
        files.add(angle.original.sha256);
      }
    }
    for (const text of product.editorial ?? []) {
      liveLink(text, envelope.displayUntil);
      check(text.variantId === variant.id && text.lang === envelope.context.lang &&
        validDate(text.reviewedAt) && millisecondsLeft(envelope.asOf, text.reviewedAt) >= 0 &&
        typeof text.body === "string" && text.body.trim() && /^[a-f0-9]{64}$/.test(text.digest));
    }
    for (const review of product.reviews ?? []) {
      liveLink(review, envelope.displayUntil);
      check(review.variantId === variant.id && validDate(review.observedAt) &&
        millisecondsLeft(envelope.asOf, review.observedAt) >= 0);
    }
    for (const group of product.opinions ?? []) {
      const votes = [group?.positive, group?.mixed, group?.negative];
      check(group?.variantId === variant.id && typeof group.topic === "string" && typeof group.setting === "string" &&
        Array.isArray(group.references) && votes.every(count => Number.isSafeInteger(count) && count >= 0) &&
        group.references.length > 0 && votes.reduce((sum,count) => sum + count) === group.references.length);
      for (const document of group.references) {
        liveLink(document, envelope.displayUntil);
        const written = dawn(document.posted);
        check(validDate(document.observedAt) && millisecondsLeft(envelope.asOf, document.observedAt) >= 0 &&
          (document.posted === undefined || (written && millisecondsLeft(document.observedAt, written) >= 0)) &&
          (document.summary === undefined || (typeof document.summary === "string" && document.summary.trim() &&
            [...document.summary].length <= 256)));
      }
    }
    const types = new Set<string>();
    const connection = product.fields?.find(field => isConnection(field?.value?.kind));
    if (connection) {
      const revision = connection.value.revision;
      check(typeof revision === "string" && /^[a-zA-Z0-9_.-]{1,96}$/.test(revision) &&
        (clip === undefined || clip.revision === revision) &&
        (product.compatibility == null || product.compatibility.revision === revision) &&
        product.fields!.every(field => field?.value?.revision === revision) &&
        (product.editorial ?? []).every(text => text.revision === revision) &&
        (product.reviews ?? []).every(review => review.revision === revision) &&
        (product.opinions ?? []).every(group => group.revision === revision));
    }
    for (const field of product.fields ?? []) {
      check(field && Array.isArray(field.proofs) && field.proofs.length && field.value && typeof field.value.kind === "string");
      for (const proof of field.proofs) liveLink(proof, envelope.displayUntil);
      const value = field.value;
      if (!isConnection(value.kind)) continue;
      check(!types.has(value.kind) && value.unit === "category" && value.number === null &&
        value.curve === null && connectorLabel(value.kind, value.label, false));
      types.add(value.kind);
      const origins = new Set<string>();
      for (const p of field.proofs) {
        check(!origins.has(p.source) && Number.isSafeInteger(p.sourceVersion) && p.sourceVersion > 0 &&
          Number.isSafeInteger(p.fieldVersion) && p.fieldVersion > 0 &&
          typeof p.digest === "string" && /^[a-f0-9]{64}$/.test(p.digest) &&
          validDate(p.observedAt) && millisecondsLeft(envelope.asOf, p.observedAt) >= 0);
        origins.add(p.source);
      }
    }
    if (product.compatibility) {
      check(product.compatibility.variantId === variant.id && Array.isArray(product.compatibility.results));
      for (const result of product.compatibility.results) {
        check(typeof result.supported === "boolean" && result.proofs.length >= 2);
        for (const proof of result.proofs) liveLink(proof, envelope.displayUntil);
      }
    }
    seen.add(variant.id);
  }
}

/** Where the renderer reads the catalog: the reader beside it, or the public address of the site. */
export const readOrigin = () => process.env.CATALOG_ORIGIN || process.env.BFF_ORIGIN || "";

/** The requests of one read. Each has the tag of its answer, or none when it brought no answer. A comparison also names its models. */
export type Asked = { path: string; tag: string | null; body?: string }[];
const plain = { credentials: "omit", redirect: "error", cache: "no-store" } as const;
const within = (signal: AbortSignal) => either(signal, AbortSignal.timeout(8000));

/** Whether the catalog would give the same answers now. Undefined when the tags cannot tell. The questions are short, and so are the answers to them. */
export async function unchanged(asked: Asked, signal: AbortSignal, send: typeof fetch = fetch) {
  if (!asked.length || asked.some(({ tag }) => !tag)) return undefined;
  const answers = await Promise.all(asked.map(async ({ path, tag, body }) => {
    const { status, body: rest } = await send(path, { ...plain, signal: within(signal), body, method: body ? "POST" : "GET",
      headers: { "If-None-Match": tag!, ...body && { "Content-Type": "application/json" } } });
    void rest?.cancel().catch(() => {});
    // A busy server says nothing of the content.
    if (status >= 500 || status === 429) throw new Interrupted(status);
    // A question that is no plain read hears "not met" in place of "not modified".
    return status === (body ? 412 : 304);
  }));
  return answers.every(Boolean);
}

export function catalog(origin: string, send: typeof fetch = fetch) {
  const url = new URL(origin), asked: Asked = [];
  // The renderer may read the catalog on its own computer. Everything else travels over HTTPS.
  check((url.protocol === "https:" || url.hostname === "127.0.0.1") && url.origin === origin, 503);
  const client = createClient<paths>({ baseUrl: url.origin + "/api/v1",
    ...plain,
    fetch: async request => {
      const { pathname, search } = new URL(request.url), post = request.method === "POST";
      const one: Asked[number] = { path: pathname + search, tag: null, ...post && { body: await request.clone().text() } };
      asked.push(one);
      const response = await send(request);
      // Classify the status before openapi-fetch tries to consume an error body.
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});
        if ([500, 502, 503, 504].includes(response.status)) throw new Interrupted(response.status);
        throw new CatalogError(response.status);
      }
      one.tag = response.headers.get("etag");
      return response;
    } });

  async function result<T extends Envelope & { data?: unknown }>(
    pending: Promise<{ response: Response; data?: T }>, expected: Context, signal: AbortSignal) {
    // openapi-fetch consumes the response body after fetch resolves. A broken
    // stream is an outage, while a complete but malformed document is invalid.
    const { data, response } = await pending.catch(error => {
      signal.throwIfAborted();
      if (error instanceof TypeError || error instanceof DOMException &&
          (error.name === "TimeoutError" || error.name === "AbortError"))
        throw new Interrupted(503, error);
      throw error;
    });
    signal.throwIfAborted();
    check(data && response.headers.get("content-type")?.split(";")[0] === "application/json");
    check(data.context?.market === expected.market && data.context.shipTo === expected.shipTo &&
      data.context.currency === expected.currency && data.context.lang === expected.lang &&
      (data.context.sourceCurrency ?? expected.currency) === (expected.sourceCurrency ?? expected.currency));
    check(typeof data.synthetic === "boolean" && Number.isSafeInteger(data.publicationVersion) &&
      data.publicationVersion > 0 && Number.isSafeInteger(data.rightsVersion) && data.rightsVersion > 0 &&
      typeof data.asOf === "string" && validDate(data.asOf) &&
      typeof data.displayUntil === "string" && validDate(data.displayUntil) &&
      millisecondsLeft(data.displayUntil, data.asOf) > 0 &&
      (data.nextCursor == null || (typeof data.nextCursor === "string" && data.nextCursor.length > 0 &&
      data.nextCursor.length <= 1024)) && data.data != null);
    return data;
  }

  const options = (signal: AbortSignal) => ({ signal: within(signal) });
  function base(query: Page | Context): Context {
    const { market, shipTo, lang, currency } = query;
    check(lang === "tr" || lang === "en", 400);
    return { market, shipTo, lang, currency };
  }
  return {
    /** Every request made here so far, for a later question whether its answer still holds. */
    asked,
    async browse(query: Page, signal: AbortSignal) {
      const request = query.q
        ? client.GET("/search", { ...options(signal), params: { query: { ...query, q: query.q } } })
        : client.GET("/products", { ...options(signal), params: { query } });
      const page = await result(request, base(query), signal);
      signal.throwIfAborted();
      products(page.data, page);
      check(!query.after || page.nextCursor !== query.after);
      // An older service does not count.
      check(page.total == null || Number.isSafeInteger(page.total) && page.total >= page.data!.length);
      return page;
    },
    async compare(context: Context, ids: string[], signal: AbortSignal) {
      check(ids.length >= 2 && ids.length <= 5 && new Set(ids).size === ids.length, 422);
      const query = base(context);
      const page = await result(client.POST("/comparisons", { ...options(signal),
        params: { query }, body: { ids: ids.map(productId) } }), query, signal);
      products(page.data, page, ids);
      return page;
    },
    async product(context: Context, id: string, signal: AbortSignal) {
      const query = base(context);
      const page = await result(client.GET("/products/{id}", { ...options(signal),
        params: { query, path: { id: productId(id) } } }), query, signal);
      products([page.data], page, [id]);
      return page;
    },
    /** Every brand and every fit of a market, also for a list that is narrowed. */
    async filters(context: Context, signal: AbortSignal) {
      const query = ordered(base(context));
      const page = await result(client.GET("/filters", { ...options(signal), params: { query } }), query, signal);
      check([page.data?.brands, page.data?.forms].every(x => Array.isArray(x) && x.every(v => typeof v === "string")));
      return page;
    },
    async measurements(context: Context, id: string, signal: AbortSignal) {
      const query = base(context);
      const page = await result(client.GET("/products/{id}/measurements", { ...options(signal),
        params: { query, path: { id: productId(id) } } }), query, signal);
      check(Array.isArray(page.data));
      for (const field of page.data) {
        const curve = field?.value?.curve;
        check(curve && ["frequency-response", "isolation", "distortion"].includes(field.value.kind) &&
          field.value.unit === (field.value.kind === "distortion" ? "%" : "dB") &&
          [field.value.revision, curve.method, curve.methodVersion, curve.rig, curve.calibration,
            curve.software, curve.fit, curve.baseline].every(v => typeof v === "string" && v.trim()) &&
          ["left", "right", "mean"].includes(curve.channel) &&
          (curve.uncertainty === null || Number.isFinite(curve.uncertainty) && curve.uncertainty >= 0) &&
          Array.isArray(curve.points) && curve.points.length >= 2 && curve.points.length <= 4096 &&
          Array.isArray(field.proofs) && field.proofs.length && Array.isArray(field.incompatibleWith) &&
          field.incompatibleWith.every(item => typeof item?.variantId === "string" &&
            ["method","rig","calibration","software","fit","channel","baseline","missing"].includes(item.reason)));
        let previous = 0;
        for (const point of curve.points) {
          check(Number.isFinite(point?.hz) && point.hz > previous && point.hz <= 200000 &&
            Number.isFinite(point.value) && Math.abs(point.value) <= 300);
          previous = point.hz;
        }
        for (const proof of field.proofs)
          check(secureLink(proof.url) && proof.source && proof.license && /^[a-f0-9]{64}$/.test(proof.digest) &&
            Date.parse(proof.observedAt) < Date.parse(proof.expiresAt) && validDate(proof.expiresAt) && millisecondsLeft(proof.expiresAt, page.displayUntil) >= 0);
      }
      return page;
    },
    async prices(context: Context, id: string, signal: AbortSignal) {
      const path = "/products/{id}/offers";
      const query = { ...base(context), sourceCurrency: context.sourceCurrency === context.currency ? undefined : context.sourceCurrency };
      const page = await result(client.GET(path, { ...options(signal),
        params: { query, path: { id: productId(id) } } }), query, signal);
      check(Array.isArray(page.data));
      const amount = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;
      for (const offer of page.data) {
        const quote = offer?.quote;
        check(quote?.variantId === id && quote.destination?.market === query.market &&
          quote.destination.shipTo === query.shipTo &&
          quote.destination.currency === (query.sourceCurrency ?? query.currency));
        check((quote.url == null || secureLink(quote.url)) &&
          (quote.condition == null || condition(quote.condition)));
        check(Number.isSafeInteger(offer.grantVersion) && offer.grantVersion > 0 &&
          validDate(offer.expiresAt) && millisecondsLeft(offer.expiresAt, page.displayUntil) >= 0);
        check((quote.stock === null || Number.isSafeInteger(quote.stock) && quote.stock >= 0) &&
          typeof offer.alertEligible === "boolean" && amount(quote.price) && (quote.shipping === null || amount(quote.shipping)) &&
          (quote.tax === null || amount(quote.tax)) && typeof quote.deliveryConfirmed === "boolean");
        if (offer.alertEligible) check(!query.sourceCurrency && quote.stock != null && quote.stock > 0 && offer.total !== null);
        if (offer.estimate != null) {
          const { rate, currency, price, total } = offer.estimate;
          check(query.sourceCurrency && currency === query.currency && offer.alertEligible === false);
          if (rate === null) check(price === null && total === null);
          else {
            const at = page.asOf;
            check(rate?.fromCurrency === query.sourceCurrency && rate.toCurrency === currency &&
              rate.source && Number.isSafeInteger(rate.grantVersion) && rate.grantVersion > 0 &&
              Number.isInteger(rate.digits) && rate.digits >= 0 && rate.digits <= 4 &&
              /^[a-f0-9]{64}$/.test(rate.digest) && [at,rate.publishedAt,rate.validUntil,rate.expiresAt].every(validDate) &&
              millisecondsLeft(at, rate.publishedAt) >= 0 && Date.parse(at) < Date.parse(rate.validUntil) &&
              millisecondsLeft(rate.expiresAt, page.displayUntil) >= 0 &&
              millisecondsLeft(rate.validUntil, page.displayUntil) >= 0 && secureLink(rate.url) &&
              amount(rate.multiplier) && rate.multiplier > 0 && rate.multiplier <= 1000000 && amount(price) &&
              (offer.total === null ? total === null : amount(total)));
          }
        }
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
