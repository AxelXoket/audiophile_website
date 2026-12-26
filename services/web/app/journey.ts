import { productId, publicQuery, type Page } from "./catalog.ts";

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
export type Workspace = { area: Area; page: Page; ids: string[]; invalid?: boolean };

export function homeMarket(lang: Page["lang"]): Page {
  return { lang, market: "TR", shipTo: "TR", currency: "TRY" };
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
  return ["premium","research","assistant","watches","notifications"].includes(area) ? "premium" as const : "account" as const;
}

export type Entry = "login" | "register";

export function entryUrl(mode: Entry, target: Workspace) {
  const { area, page, ids } = target;
  const route = "/" + page.lang + "/" + mode;
  const destination = !target.invalid && workspaceUrl(area, page, ids);
  return destination ? route + "#section=" + area + "&" + destination.split("#")[1] : route;
}

// A sign-in return is an allowlisted section plus public selection, never an arbitrary URL.
export function entryTarget(path: string, hash: string): Workspace {
  const fallback = workspace(path, "");
  if (!hash) return fallback;
  const params = new URLSearchParams(hash.slice(1));
  const [area, ...extra] = params.getAll("section");
  if (hash.length > 1400 || extra.length || !Object.hasOwn(sections, area))
    return { ...fallback, invalid:true };
  params.delete("section");
  return workspace("/" + fallback.page.lang + "/" + area, "#" + params);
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
  if (hash.length > 1400 || [...args.keys()].some(k => k !== "id" &&
    (!["market","shipTo","currency"].includes(k) || args.getAll(k).length !== 1)) ||
    !market || !shipTo || !currency || !/^[A-Z]{2}$/.test(market) || !/^[A-Z]{2}$/.test(shipTo) ||
    !/^[A-Z]{3}$/.test(currency) || !supports(area, ids)) return { ...empty, invalid: true };
  return { area, page: { lang, market, shipTo, currency }, ids };
}

// A section chosen before sign-in survives it. Everyone else starts on the home page in the same language.
// Without a saved link, "/" picks the language for the visitor.
export function arrival(link: string | null) {
  if (!link) return "/";
  const [path, fragment = ""] = link.split("#");
  const { area, page, ids, invalid } = workspace(path, fragment && "#" + fragment);
  return area !== "account" && !invalid && workspaceUrl(area, page, ids) || "/" + page.lang;
}

const selectionKey = "catalog.google.selection";
const windowMs = 5 * 60 * 1000;
type Store = Pick<Storage, "setItem" | "getItem" | "removeItem">;

export function googleSelection(action: "save" | "consume" | "clear", location: Pick<Location, "pathname" | "hash">,
  storage?: Store, now = Date.now()): string | null {
  try {
    const tab = storage ?? window.sessionStorage;
    const saved = action === "consume" ? tab.getItem(selectionKey) : null;
    tab.removeItem(selectionKey);
    if (action === "save") {
      const { area, page, ids, invalid } = workspace(location.pathname, location.hash);
      if (!invalid && location.pathname === "/" + page.lang + "/" + area)
        tab.setItem(selectionKey, JSON.stringify({area, ...page, ids, time:now}));
    }
    if (!saved || saved.length > 1450) return null;
    const data = JSON.parse(saved);
    if (!data || Object.keys(data).sort().join() !== "area,currency,ids,lang,market,shipTo,time") return null;
    const {area,lang,market,shipTo,currency,ids,time} = data;
    if (!Number.isSafeInteger(time) || time > now || now - time >= windowMs ||
        (lang !== "tr" && lang !== "en") || typeof area !== "string" || !Object.hasOwn(sections,area) ||
        !Array.isArray(ids) || !ids.every(v => typeof v === "string") ||
        ![market,shipTo,currency].every(v => typeof v === "string")) return null;
    const link = workspaceUrl(area as Area,{lang,market,shipTo,currency},ids);
    if (!link) return null;
    const [path,fragment] = link.split("#");
    return workspace(path,"#"+fragment).invalid ? null : link;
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
