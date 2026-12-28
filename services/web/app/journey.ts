import { parsePage, productId, publicQuery, type Page } from "./catalog.ts";
import { browseUrl, cardAnchor, detailUrl } from "./catalogDesign.ts";

export const sections = {
  account: ["Hesabım", "Account"],
  collection: ["Koleksiyon", "Collection"],
  premium: ["Premium", "Premium"],
  research: ["Derin araştırma", "Deep research"],
  assistant: ["Asistan", "Assistant"],
  watches: ["Fiyat takibi", "Price watches"],
  notifications: ["Bildirimler", "Notifications"],
  history: ["Geçmiş", "History"],
  privacy: ["Verilerim", "Privacy"],
  security: ["Güvenlik", "Security"]
} as const;
export type Area = keyof typeof sections;

const site = "The Audiophile Catalog";
/** The title of a page that shows one model. */
export const modelTitle = (model: string) => model + " \u00b7 " + site;
/** The tab title of an address. One that no page answers gets the title of the missing page. */
export function pageTitle(path: string): string {
  const parts = path.split("/").filter(Boolean), [, place, ...rest] = parts;
  const tr = parts[0] === "tr", local = tr || parts[0] === "en";
  const pick = (turkish: string, english: string) => tr ? turkish : english;
  const name = !parts.length || local && parts.length === 1 ? "" :
    path === "/account" ? "Sign in" :
    !local ? null :
    place === "products" ? rest.length === 1 ? pick("Kulaklık","Headphone") : null :
    rest.length ? null :
    place === "login" ? pick("Giriş yap","Sign in") :
    place === "register" ? pick("Hesap oluştur","Create account") :
    place === "catalog" ? pick("Katalog","Catalog") :
    place === "compare" ? pick("Karşılaştırma","Comparison") :
    Object.hasOwn(sections,place) ? sections[place as Area][tr ? 0 : 1] : null;
  return name === "" ? site : (name ?? pick("Sayfa bulunamadı","Page not found")) + " \u00b7 " + site;
}
/** The sentence under the home page's title. It is also what the site says about itself to a search engine. */
export const siteLead = (tr: boolean) => tr ? "Kulaklıkları keşfet. Açıklama, dinleyici görüşü ve video incelemesi tek yerde." :
  "Explore headphones. Descriptions, listener opinions and video reviews in one place.";

/** What a page says to a search engine and to a shared link: one sentence, and its plainest address in both languages.
    Only the home page, the catalog of a market and a product that answered are for search; every other page has no
    address. `model` is the name a product page shows, `failed` says that the page has nothing of its own to show. */
export function pageHead(path: string, search: string, tr: boolean, model?: string, failed = false) {
  // The gateway reads the language and the section of an address in any case, so the page does too.
  const [lang, place, id, ...rest] = path.split("/").filter(Boolean).map((part, at) => at < 2 ? part.toLowerCase() : part);
  const both = (write: (lang: Page["lang"]) => string) => ({ tr: write("tr"), en: write("en") });
  const none = { description: siteLead(tr), addresses: null };
  if (failed || lang !== undefined && lang !== "tr" && lang !== "en") return none;
  if (place === undefined) return { description: siteLead(tr), addresses: both(lang => "/" + lang) };
  try {
    const words = new URLSearchParams(search);
    if (place === "products") words.delete("sourceCurrency");
    const { market, shipTo, currency, q, after, page } = parsePage(lang ?? "", words);
    // A search and a later page of the list belong to one visit. A filter and a sort lead back to the whole catalog.
    if (place === "catalog" && id === undefined && q === undefined && after === undefined && page === undefined) return {
      addresses: both(lang => browseUrl({ lang, market, shipTo, currency }, {})),
      description: tr ? "Kulaklık kataloğu. Markaya ve yerleşime göre süz, modelleri yan yana karşılaştır." :
        "The headphone catalog. Filter by brand and fit, and compare models side by side." };
    if (place === "products" && id !== undefined && !rest.length && model) return {
      addresses: both(lang => detailUrl({ lang, market, shipTo, currency }, decodeURIComponent(id))),
      description: model + (tr ? ": özellikler ve kaynak bağlantıları." : ": specifications and source links.") };
  } catch { /* An address that its page refuses is not for search. */ }
  return none;
}

// `back` is a catalog or product address of this site, the place to return to after sign-in.
export type Workspace = { area: Area; page: Page; ids: string[]; invalid?: boolean; back?: string };

export function homeMarket(lang: Page["lang"]): Page {
  return { lang, market: "TR", shipTo: "TR", currency: "TRY" };
}

const placeless = /^\/(?:tr|en)\/(?:catalog|compare|products\/[^/]+)$/;
/** Where a catalog, product or comparison address that names no market, delivery place or currency leads: the same
    address in the home market. An address that names any of the three stays as written, and its page judges it. */
export function homeAddress(url: URL): string | null {
  const names = ["market", "shipTo", "currency"] as const;
  if (!placeless.test(url.pathname) || names.some(name => url.searchParams.has(name))) return null;
  const words = new URLSearchParams(url.search), market = homeMarket(url.pathname.slice(1, 3) as Page["lang"]);
  for (const name of names) words.set(name, market[name]);
  return url.pathname + "?" + words;
}

export function publicId(id: string) {
  try { return productId(id); } catch { return null; }
}

function supports(area: Area, ids: string[]) {
  return ids.length <= (area === "watches" ? 1 : area === "research" || area === "assistant" ? 5 : 0)
    && ids.length === new Set(ids).size && ids.every(publicId);
}

// Keep selection in the fragment. Never forward account data or a return URL to SSR.
export function workspaceUrl(area: Area, { lang, market, shipTo, currency }: Page, ids: string[] = []) {
  if (!supports(area, ids)) return null;
  const args = new URLSearchParams(publicQuery({ lang, market, shipTo, currency }));
  for (const id of ids) args.append("id", id);
  return "/" + lang + "/" + area + "#" + args;
}

// The header has one item for each area. Every other section sits under one of them.
export function topPlace(area: Area) {
  if (area === "collection") return area;
  return ["premium","research","assistant","watches","notifications"].includes(area) ? "research" as const : "account" as const;
}

const listKey = "catalog.list";
/** This tab remembers the list that it shows and its models, so each of them leads back to its page and its filters. */
export function keepList(address: string, ids: string[], tab?: Pick<Storage,"setItem">) {
  try { (tab ?? sessionStorage).setItem(listKey,JSON.stringify([address,...ids])); } catch { /* A restricted tab leads back to the whole catalog. */ }
}
/** The list that this tab showed last, for an address of the whole catalog. A model finds it at its own card, and only when the list held it. It is
    written again from its parts, in the language of that address. A list of another market or without a model is not the way back. */
export function lastList(whole: string, id?: string, tab?: Pick<Storage,"getItem">): string {
  try {
    const [kept, ...ids] = JSON.parse((tab ?? sessionStorage).getItem(listKey)!);
    if (id === undefined ? !ids.length : !ids.includes(id)) return whole;
    const parts = (address: string) => new URLSearchParams(/^\/(?:tr|en)\/catalog\?(.*)$/.exec(address)![1]);
    const lang = whole.slice(1,3), here = parsePage(lang,parts(whole)), list = parsePage(lang,parts(kept));
    if (list.market === here.market && list.shipTo === here.shipTo && list.currency === here.currency)
      return browseUrl(list,{ page:list.page }) + (id === undefined ? "" : "#" + cardAnchor(id));
  } catch { /* No list was shown, or its address is not one that the catalog reads. */ }
  return whole;
}

export type Entry = "login" | "register";

// No fragment, and no address inside one, is longer than this.
const longest = 1400;
// The whole of an address that may be returned to: the catalog with its query and one card, or a product with its query.
const own = /^\/(tr|en)\/(catalog|products\/([^/?#]+))\/?\?([^#]*)(?:#card-([^#]*))?$/;

/** A catalog or product address of this site, written again from its parts in the given language. Anything else is null. */
export function ownAddress(link: unknown, lang?: Page["lang"]): string | null {
  const [, language, place, id, search, card] = typeof link === "string" && link.length <= longest && own.exec(link) || [];
  if (!language) return null;
  try {
    const query = new URLSearchParams(search);
    if (place === "catalog") {
      const page = parsePage(lang ?? language, query);
      // Search words stay on the catalog page, and a cursor belongs to one list in one language. Without either the
      // card may stand on another page of the list, so the page of its model is the place. A number is the same page in both languages.
      const whole = page.q === undefined && (page.after === undefined || page.lang === language);
      if (!whole && card !== undefined) return detailUrl(page, card);
      const list = publicQuery({ ...page, q:undefined, after:whole ? page.after : undefined, page:whole ? page.page : undefined });
      // A number that the catalog writes in a form it does not read back makes no address.
      parsePage(page.lang, new URLSearchParams(list));
      return "/" + page.lang + "/catalog?" + list + (card === undefined ? "" : "#" + cardAnchor(card));
    }
    // The product page takes the market and, at most, one source currency. It has no cards.
    const source = query.getAll("sourceCurrency");
    query.delete("sourceCurrency");
    if (source.length > 1 || (source.length && !/^[A-Z]{3}$/.test(source[0])) ||
        [...query.keys()].some(key => !["market","shipTo","currency"].includes(key))) return null;
    return detailUrl(parsePage(lang ?? language, query), decodeURIComponent(id)) + (source.length ? "&sourceCurrency=" + source[0] : "");
  } catch {
    return null;
  }
}

export function entryUrl(mode: Entry, target: Workspace) {
  const { area, page, ids } = target;
  const route = "/" + page.lang + "/" + mode;
  const destination = !target.invalid && workspaceUrl(area, page, ids);
  if (!destination) return route;
  const section = "#section=" + area + "&" + destination.split("#")[1];
  // A place to return to that would outgrow the fragment is left out, and sign-in leads where it leads without one.
  const place = ownAddress(target.back);
  const back = place ? "&back=" + encodeURIComponent(place) : "";
  return route + section + (section.length + back.length <= longest ? back : "");
}

// A sign-in return is an allowlisted section plus public selection and, at most, one catalog or product address of this
// site in the page's language. It is never an arbitrary URL.
export function entryTarget(path: string, hash: string): Workspace {
  const fallback = workspace(path, "");
  if (!hash) return fallback;
  const params = new URLSearchParams(hash.slice(1));
  const [area, ...extra] = params.getAll("section");
  const places = params.getAll("back"), back = ownAddress(places[0], fallback.page.lang);
  if (hash.length > longest || extra.length || !Object.hasOwn(sections, area) || places.length > (back ? 1 : 0))
    return { ...fallback, invalid:true };
  params.delete("section");
  params.delete("back");
  const target = workspace("/" + fallback.page.lang + "/" + area, "#" + params);
  return back && !target.invalid ? { ...target, back } : target;
}

export function workspace(path: string, hash: string): Workspace {
  const [, language, section] = path.split("/");
  const lang = language === "tr" ? "tr" : "en";
  const area = Object.hasOwn(sections, section) ? section as Area : "account";
  const empty = { area, page: homeMarket(lang), ids: [] };
  if (!hash || path === "/account") return empty;
  const args = new URLSearchParams(hash.slice(1));
  const ids = args.getAll("id");
  const market = args.get("market"), shipTo = args.get("shipTo"), currency = args.get("currency");
  if (hash.length > longest || [...args.keys()].some(k => k !== "id" &&
    (!["market","shipTo","currency"].includes(k) || args.getAll(k).length !== 1)) ||
    !market || !shipTo || !currency || !/^[A-Z]{2}$/.test(market) || !/^[A-Z]{2}$/.test(shipTo) ||
    !/^[A-Z]{3}$/.test(currency) || !supports(area, ids)) return { ...empty, invalid: true };
  return { area, page: { lang, market, shipTo, currency }, ids };
}

/** What a link kept across sign-in stands for: a catalog or product address to return to, or a section with its selection. */
export function linkTarget(link: string): Workspace {
  const back = ownAddress(link);
  const [path, fragment = ""] = link.split("#");
  if (!back) return workspace(path, fragment && "#" + fragment);
  // The address names its language and its market, and the sign-in page keeps both.
  const said = new URLSearchParams(back.split(/[?#]/)[1]), market = ["market","shipTo","currency"].map(key => [key, said.get(key)!]);
  return { area:"account", page:parsePage(back.slice(1,3), new URLSearchParams(market)), ids:[], back };
}

// A catalog or product address, or a section, chosen before sign-in survives it. Everyone else starts on the home page
// in the same language. Without a saved link, "/" picks the language for the visitor.
export function arrival(link: string | null) {
  if (!link) return "/";
  const { area, page, ids, invalid, back } = linkTarget(link);
  return back ?? (area !== "account" && !invalid && workspaceUrl(area, page, ids) || "/" + page.lang);
}

const selectionKey = "catalog.google.selection";
const windowMs = 5 * 60 * 1000;
type Store = Pick<Storage, "setItem" | "getItem" | "removeItem">;

export function googleSelection(action: "save" | "consume" | "clear", location: Pick<Location, "pathname" | "hash"> & { back?: string },
  storage?: Store, now = Date.now()): string | null {
  try {
    const tab = storage ?? window.sessionStorage;
    const saved = action === "consume" ? tab.getItem(selectionKey) : null;
    tab.removeItem(selectionKey);
    if (action === "save") {
      const { area, page, ids, invalid } = workspace(location.pathname, location.hash);
      // A place to return to that is not this site's own saves nothing.
      const back = location.back === undefined ? undefined : ownAddress(location.back);
      if (!invalid && back !== null && location.pathname === "/" + page.lang + "/" + area)
        tab.setItem(selectionKey, JSON.stringify({area, ...page, ids, time:now, ...(back ? {back} : {})}));
    }
    if (!saved || saved.length > 2 * longest) return null;
    const data = JSON.parse(saved);
    if (!data || !["area,currency,ids,lang,market,shipTo,time","area,back,currency,ids,lang,market,shipTo,time"]
      .includes(Object.keys(data).sort().join())) return null;
    const {area,lang,market,shipTo,currency,ids,time,back} = data;
    if (!Number.isSafeInteger(time) || time > now || now - time >= windowMs ||
        (lang !== "tr" && lang !== "en") || typeof area !== "string" || !Object.hasOwn(sections,area) ||
        !Array.isArray(ids) || !ids.every(v => typeof v === "string") ||
        ![market,shipTo,currency].every(v => typeof v === "string")) return null;
    const link = workspaceUrl(area as Area,{lang,market,shipTo,currency},ids);
    if (!link) return null;
    const [path,fragment] = link.split("#");
    if (workspace(path,"#"+fragment).invalid) return null;
    // A kept place is judged again when it is read, like the section beside it.
    return "back" in data ? ownAddress(back) : link;
  } catch {
    // Storage may be disabled. A successful sign-in still opens the home page.
    return null;
  }
}

// Preserve an explicit checkbox choice only in this tab during Google verification.
export function rememberGoogle(action: "read" | "save" | "clear", storage?: Store, now = Date.now()): boolean {
  const key = "catalog.google.remember";
  try {
    const tab = storage ?? window.sessionStorage;
    if (action === "save") tab.setItem(key,String(now));
    else if (action === "clear") tab.removeItem(key);
    else {
      const value = tab.getItem(key);
      if (!value || !/^[1-9][0-9]{0,15}$/.test(value)) return false;
      const start = Number(value);
      return Number.isSafeInteger(start) && start <= now && now - start < windowMs;
    }
  } catch {
    // Unavailable storage must never opt a browser into persistence.
  }
  return false;
}

/** One value handed to the next sign-in page of this tab and read there once. Without storage nothing is handed over. */
function handOver(key: string, action: "save" | "consume", value: unknown, storage?: Store): unknown {
  try {
    const tab = storage ?? window.sessionStorage;
    if (action === "save") { tab.setItem(key,JSON.stringify(value)); return value; }
    const found = tab.getItem(key);
    tab.removeItem(key);
    return found ? JSON.parse(found) : undefined;
  } catch {
    return undefined;
  }
}

// A step in progress goes with the reader to the page's other language: its name and its times, never what was typed.
// The page that takes it judges it like any kept step.
export const carriedStep = (action: "save" | "consume", step?: unknown, storage?: Store) =>
  handOver("catalog.entry.step",action,step,storage);

// A confirmed e-mail address is told once, on the sign-in page that follows.
export const mailConfirmed = (action: "save" | "consume", storage?: Store) =>
  handOver("catalog.mail.confirmed",action,1,storage) === 1;
