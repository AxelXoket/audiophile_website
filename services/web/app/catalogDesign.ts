import { connectorLabel, isConnection } from "./connections.ts";
import type { components } from "./catalog.generated";
import { productId, publicQuery, type catalog, type Page } from "./catalog.ts";

type Schemas = components["schemas"];
// The generated gallery item intersects Photo with an empty OpenAPI refinement.
export type Product = Omit<Schemas["Product"], "gallery"> & { gallery?: Schemas["Photo"][] };
export type Field = components["schemas"]["PublishedField"];
export type Listing = Pick<Product, "variant" | "formLabel" | "identitySources" | "photo" | "lowestOffer" | "lowestTotal" | "listPrice" | "fields"> &
  { facts?: string[] };

export const options = {
  driver: {
    dynamic: ["Dinamik", "Dynamic"], planar: ["Düzlemsel manyetik", "Planar magnetic"],
    armature: ["Dengeli armatür", "Balanced armature"], electrostatic: ["Elektrostatik", "Electrostatic"],
    hybrid: ["Hibrit", "Hybrid"]
  },
  enclosure: { open: ["Açık arka","Open back"], closed: ["Kapalı arka","Closed back"],
    "semi-open": ["Yarı açık","Semi-open"] },
  connection: { wireless: ["Kablosuz","Wireless"], wired: ["Kablolu","Wired"] },
  form: { "in-ear": ["Kulak içi","In-ear"], "wireless-in-ear": ["Kablosuz kulak içi","Wireless in-ear"],
    "over-ear": ["Kulak çevreleyen","Over-ear"], "on-ear": ["Kulak üzerine oturan","On-ear"] },
  condition: { new: ["Sıfır","New"], used: ["İkinci el","Used"], refurbished: ["Yenilenmiş","Refurbished"],
    "open-box": ["Açık kutu","Open box"], demo: ["Teşhir","Display"], damaged: ["Hasarlı","Damaged"],
    unknown: ["Durum belirtilmedi","Condition unknown"] }
} as const;

/** Where the ready weights of the filters stop, in grams. The in-ears of the catalog weigh a few grams, and most of the other models lie between 200 and 400. */
export const weights = [10, 50, 250, 300, 400];

export function label(group: keyof typeof options, key: string, tr: boolean) {
  const values: Record<string, readonly string[]> = options[group];
  return Object.hasOwn(values, key) ? values[key][tr ? 0 : 1] : key;
}

// A page lists the values of a model in this order.
const fields = {
  driver: ["Sürücü teknolojisi", "Driver technology"], "driver-size": ["Sürücü çapı", "Driver size"], enclosure: ["Kabin", "Enclosure"],
  impedance: ["Empedans", "Impedance"], sensitivity: ["Hassasiyet", "Sensitivity"], "frequency-range": ["Frekans aralığı", "Frequency range"],
  weight: ["Ağırlık", "Weight"], "device-plug": ["Cihaz fişi", "Device plug"], "headphone-plug": ["Kulaklık ucu", "Headphone end"],
  cable: ["Kablo uzunluğu", "Cable length"], wireless: ["Kablosuz", "Wireless"], bluetooth: ["Bluetooth sürümü", "Bluetooth version"],
  codecs: ["Bluetooth kodekleri", "Bluetooth codecs"], battery: ["Pil süresi (en çok)", "Battery life (up to)"],
  "frequency-response": ["Frekans yanıtı", "Frequency response"], isolation: ["Yalıtım", "Isolation"], distortion: ["Bozulma", "Distortion"]
};
export const kinds = Object.keys(fields) as Field["value"]["kind"][];
/** The name of a value, also where a model does not state it. */
export const factName = (kind: Field["value"]["kind"], tr: boolean) => fields[kind][tr ? 0 : 1];
const units: Record<string, string[]> = { "driver-size": ["mm"], impedance: ["ohm"], sensitivity: ["dB", "dB/mW", "dB/V"], weight: ["g"], cable: ["m"], battery: ["h"] };
const codecs: Record<string, string> = { aac: "AAC", aptx: "aptX", "aptx-adaptive": "aptX Adaptive", "aptx-hd": "aptX HD", "aptx-ll": "aptX Low Latency",
  lc3: "LC3", ldac: "LDAC", sbc: "SBC" };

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

export const radio = ["wireless","bluetooth","codecs"];

/** A maker who names a plug on either end and nothing of a radio sells a wired model. Its battery feeds a noise canceller or an amplifier. */
export const wired = (kinds: string[]) => ["device-plug","headphone-plug"].some(kind => kinds.includes(kind)) && !radio.some(kind => kinds.includes(kind));

/** What a model is, in the two short lines where its card tells a price. */
export function facts(values: Field[] = [], tr: boolean, form?: string) {
  const told = new Map(values.map(field => [field.value.kind,describe(field,tr,form)?.value]));
  // The plugs have their own names on the page of the model, where a long one has room.
  const link = told.get("wireless") ?? (wired([...told.keys()]) ? tr ? "Kablolu" : "Wired" : undefined);
  return [[told.get("driver"),told.get("enclosure")],[link,told.get("weight")]].map(line => line.filter(Boolean).join(" · ")).filter(Boolean);
}

/** A neckband carries its battery, so it weighs more than this, and a single earbud weighs less. */
const earbud = 12;

/** A field of the catalog, or a fact of a research answer, as a name and a value in words. The makers weigh one earbud of a pair, and with `form` the weight says so. */
export function describe(field: { value: Pick<Field["value"], "kind" | "label" | "number" | "unit"> }, tr: boolean, form?: string) {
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
  if (kind === "codecs") {
    const names = (code ?? "").split("+").map(name => Object.hasOwn(codecs, name) ? codecs[name] : "");
    return names.every(Boolean) && unit === "category" ? { title, value: names.join(" / ") } : null;
  }
  if (kind === "bluetooth") return code && unit === "version" ? { title, value: code } : null;
  const say = (value: number) => value.toLocaleString(tr ? "tr-TR" : "en-US", {maximumFractionDigits: 10});
  if (kind === "frequency-range") {
    const ends = (code ?? "").split("-").map(Number);
    return ends.length === 2 && ends[0] < ends[1] && unit === "Hz" ? { title, value: ends.map(say).join("-") + " Hz" } : null;
  }
  if (number == null || !Number.isFinite(number) || number <= 0 || !units[kind]?.includes(unit)) return null;
  const value = say(number) + " " + (unit === "ohm" ? "Ω" : unit === "h" && tr ? "saat" : unit);
  // A line does not break inside the weight of a pair.
  return { title, value: kind === "weight" && form === "wireless-in-ear" && number < earbud ? ("2 × " + value).replaceAll(" ","\u00a0") : value };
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

/** The same list with some changes. It opens at its first page, unless the changes name another one. */
export function browseUrl(page: Page, changes: Partial<Page>) {
  const query = { ...page, page: undefined, ...changes, after: undefined };
  return "/" + query.lang + "/catalog?" + publicQuery(query);
}

/** The page that sets models of one market beside each other, in the order they are given. */
export function compareUrl(page: Page, ids: string[]) {
  const { market, shipTo, currency, lang } = page;
  return "/" + lang + "/compare?" + publicQuery({ market, shipTo, currency, lang }) + ids.map(id => "&id=" + encodeURIComponent(id)).join("");
}

export const cardAnchor = (id: string) => "card-" + productId(id);

// Find the exact variant in the same result page that its link opens. A similar model never qualifies.
export async function findCard(reader: Pick<ReturnType<typeof catalog>, "browse">, page: Page,
  item: { brand: string; model: string; cards?: string[] }, signal = new AbortController().signal) {
  if (!item.cards) return null;
  const { lang, market, shipTo, currency } = page;
  const query = { lang, market, shipTo, currency, q: item.brand + " " + item.model };
  const { data } = await reader.browse(query, signal);
  const plain = (text: string) => text.toLowerCase().replace(/[ ._-]/g, "");
  const found = data!.find(({ variant }) => item.cards!.includes(variant.id) &&
    plain(variant.brand) === plain(item.brand) && plain(variant.model) === plain(item.model));
  return found ? { id:found.variant.id, href:browseUrl(query, {}) + "#" + cardAnchor(found.variant.id) } : null;
}

export function detailUrl(page: Page, id: string) {
  const { market, shipTo, currency, lang } = page;
  return "/" + lang + "/products/" + encodeURIComponent(productId(id)) + "?" + publicQuery({ market, shipTo, currency, lang });
}
