import { connectorLabel, isConnection } from "./connections.ts";
import type { components } from "./catalog.generated";
import { productId, publicQuery, type catalog, type Page } from "./catalog.ts";

type Schemas = components["schemas"];
// The generated gallery item intersects Photo with an empty OpenAPI refinement.
export type Product = Omit<Schemas["Product"], "gallery"> & { gallery?: Schemas["Photo"][] };
export type Field = components["schemas"]["PublishedField"];
export type Listing = Pick<Product, "variant" | "formLabel" | "identitySources" | "photo" | "lowestOffer" | "lowestTotal" | "listPrice" | "fields">;

export const options = {
  driver: {
    dynamic: ["Dinamik", "Dynamic"], planar: ["Düzlemsel manyetik", "Planar magnetic"],
    armature: ["Dengeli armatür", "Balanced armature"], electrostatic: ["Elektrostatik", "Electrostatic"],
    hybrid: ["Hibrit", "Hybrid"]
  },
  enclosure: { open: ["Açık arka","Open back"], closed: ["Kapalı arka","Closed back"],
    "semi-open": ["Yarı açık","Semi-open"] },
  form: { "in-ear": ["Kulak içi","In-ear"], "wireless-in-ear": ["Kablosuz kulak içi","Wireless in-ear"],
    "over-ear": ["Kulak çevreleyen","Over-ear"], "on-ear": ["Kulak üzerine oturan","On-ear"] },
  condition: { new: ["Sıfır","New"], used: ["İkinci el","Used"], refurbished: ["Yenilenmiş","Refurbished"],
    "open-box": ["Açık kutu","Open box"], demo: ["Teşhir","Display"], damaged: ["Hasarlı","Damaged"],
    unknown: ["Durum belirtilmedi","Condition unknown"] }
} as const;

export function label(group: keyof typeof options, key: string, tr: boolean) {
  const values: Record<string, readonly string[]> = options[group];
  return Object.hasOwn(values, key) ? values[key][tr ? 0 : 1] : key;
}

const fields = {
  "device-plug": ["Cihaz fişi", "Device plug"], "headphone-plug": ["Kulaklık ucu", "Headphone end"],
  wireless: ["Kablosuz", "Wireless"],
  driver: ["Sürücü teknolojisi", "Driver technology"], enclosure: ["Kabin", "Enclosure"],
  sensitivity: ["Hassasiyet", "Sensitivity"], impedance: ["Empedans", "Impedance"],
  weight: ["Ağırlık", "Weight"], "frequency-response": ["Frekans yanıtı", "Frequency response"],
  isolation: ["Yalıtım", "Isolation"], distortion: ["Bozulma", "Distortion"]
};

// The contract lists the same names, in the same order, under x-parts.
const partNames = { en:["Character","Sound","Comfort","Suits","Measured"], tr:["Karakter","Ses","Konfor","Kime uyar","Ölçülen"] };

/** A description written in five labelled parts, as names and words. Any other text has no parts and is shown as it is. */
export function parts(body: string, lang: "en" | "tr") {
  const names = partNames[lang];
  const found = new RegExp("^" + names.map(name => name + ": (.+?)").join(" ") + "$").exec(body)?.slice(1);
  // A name inside a part means the line could be cut at more than one place. Such a text stays whole.
  if (!found || found.some(words => names.some(name => words.includes(name + ":")))) return undefined;
  return found.map((words, place) => [names[place], words] as const);
}

/** A field of the catalog, or a fact of a research answer, as a name and a value in words. */
export function describe(field: { value: Pick<Field["value"], "kind" | "label" | "number" | "unit"> }, tr: boolean) {
  const { kind, label: code, number, unit } = field.value;
  const title = fields[kind]?.[tr ? 0 : 1];
  if (!title) return null;
  if (isConnection(kind)) {
    const value = connectorLabel(kind, code, tr);
    return value && unit === "category" ? { title, value } : null;
  }
  if (kind === "driver" || kind === "enclosure") {
    if (!code || !Object.hasOwn(options[kind], code) || unit !== "category") return null;
    return { title, value: label(kind, code, tr) };
  }
  if (number == null || !Number.isFinite(number) || number <= 0 ||
    !(kind === "weight" && unit === "g" || kind === "impedance" && unit === "ohm" ||
      kind === "sensitivity" && (unit === "dB/mW" || unit === "dB/V"))) return null;
  return { title, value: number.toLocaleString(tr ? "tr-TR" : "en-US", {maximumFractionDigits: 10}) +
    " " + (unit === "ohm" ? "Ω" : unit) };
}

// A card has room for the short name of the United States, and a price in euros may stand for the whole euro area. An older browser still writes Turkey
// where the server writes Türkiye. Every other country keeps its own name.
export const lands = [{ US:"US", EU:"Euro area", TR:"Türkiye" },{ US:"ABD", EU:"Avro bölgesi", TR:"Türkiye" }].map((own: Record<string,string>,tr) => {
  const names = new Intl.DisplayNames(tr ? "tr" : "en",{ type:"region" });
  return (code: string) => own[code] ?? names.of(code);
});

/** Where a page buys and where it delivers, in words: one name when both are the same country. */
export const placeName = ({ market, shipTo }: { market: string; shipTo: string }, tr: boolean) => market === shipTo ? lands[+tr](market) :
  lands[+tr](market) + (tr ? " pazarı, teslimat " : ", delivered to ") + lands[+tr](shipTo);

/** Every price on the site uses this form. */
export function money(amount: number, currency: string, tr: boolean) {
  return amount.toLocaleString(tr ? "tr-TR" : "en-US",{ style:"currency", currency, minimumFractionDigits:Number.isInteger(amount) ? 0 : 2 });
}

export function photos(product: Product) {
  const files = new Set<string>(), urls = new Set<string>();
  return [product.photo, ...product.gallery ?? []].filter(photo => photo != null).filter(photo => {
    if (files.has(photo.original.sha256) || urls.has(photo.url)) return false;
    files.add(photo.original.sha256);
    urls.add(photo.url);
    return true;
  });
}

export function browseUrl(page: Page, changes: Partial<Page>) {
  const query = { ...page, ...changes, after: undefined };
  return "/" + query.lang + "/catalog?" + publicQuery(query);
}

export const cardAnchor = (id: string) => "card-" + productId(id);

// Find the exact variant in the same result page that the link opens. A similar model never qualifies.
export async function findCard(reader: Pick<ReturnType<typeof catalog>, "browse">, page: Page,
  item: { brand: string; model: string; cards?: string[] }, signal: AbortSignal) {
  if (!item.cards) return null;
  const { lang, market, shipTo, currency } = page;
  const query = { lang, market, shipTo, currency, q: item.brand + " " + item.model };
  const { data } = await reader.browse(query, signal);
  const plain = (text: string) => text.toLowerCase().replace(/[ ._-]/g, "");
  const found = data!.find(({ variant }) => item.cards!.includes(variant.id) &&
    plain(variant.brand) === plain(item.brand) && plain(variant.model) === plain(item.model));
  return found ? browseUrl(query, {}) + "#" + cardAnchor(found.variant.id) : null;
}

export function detailUrl(page: Page, id: string) {
  const { market, shipTo, currency, lang } = page;
  return "/" + lang + "/products/" + encodeURIComponent(productId(id)) + "?" + publicQuery({ market, shipTo, currency, lang });
}
