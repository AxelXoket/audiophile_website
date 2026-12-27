// Every picture of the collection, found by its folder. A new cover needs no line here: its folder carries the id of its catalog model.
const files = import.meta.glob<string>("./assets/{collection,sky}/*/hero.webp", { eager:true, import:"default" });
const file = (folder: string) => files["./assets/" + folder + "/hero.webp"];

type Drawing = {
  key: string; brand: string; model: string; source: string;
  // Name the option when the same model name covers different hardware.
  option?: string;
  // Catalog variants of the exact option drawn: one per regional barcode, or the catalog's own code for a model without one.
  cards?: string[];
};

// Representative drawings. The references identify models, not licensed photography.
const drawings: Drawing[] = [
  { key: "clearmg", brand: "Focal", model: "Clear MG", source: "https://www.focal.com/products/clear-mg",
    cards: ["gtin-03544052726152"] },
  { key: "hd599", brand: "Sennheiser", model: "HD 599", source: "https://us.sennheiser-hearing.com/products/hd-599",
    cards: ["gtin-04044155207576", "gtin-00615104270992"] },
  { key: "awkt1", brand: "Audio-Technica", model: "ATH-AWKT", source: "https://www.audio-technica.co.jp/product/ATH-AWKT",
    cards: ["gtin-04961310153212", "gtin-04961310153199"] },
  { key: "elite", brand: "Meze Audio", model: "Elite", source: "https://mezeaudio.com/pages/elite",
    cards: ["gtin-00698596028814"] },
  { key: "celestee", brand: "Focal", model: "Celestee", source: "https://www.focal.com/products/celestee",
    cards: ["gtin-03544054727164"] },
  { key: "meze", brand: "Meze Audio", model: "109 PRO", source: "https://mezeaudio.com/pages/109-pro",
    cards: ["gtin-00615517935624"] },
  { key: "sony", brand: "Sony", model: "WH-1000XM6", source: "https://www.sony.jp/headphone/products/WH-1000XM6/",
    cards: ["gtin-04548736176843"] },
  { key: "bathys", brand: "Focal", model: "Bathys", source: "https://www.focal.com/products/bathys",
    cards: ["focal-bathys"] },
  { key: "lcd3", brand: "Audeze", model: "LCD-3", source: "https://www.audeze.com/products/lcd-3",
    cards: ["gtin-00819343015028"] },
  { key: "stellia", brand: "Focal", model: "Stellia", source: "https://www.focal.com/products/stellia",
    cards: ["gtin-03544053725062"] },
  { key: "hd", brand: "Sennheiser", model: "HD 800 S", source: "https://us.sennheiser-hearing.com/products/hd-800-s",
    cards: ["gtin-04044155209280", "gtin-00615104273009"] },
  { key: "ft13", brand: "FiiO", model: "FT13", source: "https://www.fiio.com/ft13_picture",
    cards: ["fiio-ft13"] },
  { key: "poet", brand: "Meze Audio", model: "Poet", source: "https://mezeaudio.com/pages/poet",
    cards: ["gtin-00698596028593"] },
  { key: "dt", brand: "beyerdynamic", model: "DT 770 PRO", option: "80 Ω", source: "https://global.beyerdynamic.com/p/dt-770-pro-80-ohm",
    cards: ["gtin-04010118474743"] },
  { key: "classics", brand: "Meze Audio", model: "99 CLASSICS 2ND GEN", source: "https://mezeaudio.com/pages/99-classics-v2",
    cards: ["gtin-00698596028876"] },
  { key: "ch720", brand: "Sony", model: "WH-CH720N", source: "https://www.sony.jp/headphone/products/WH-CH720N/",
    cards: ["gtin-04548736142411"] },
  { key: "azur", brand: "Focal", model: "Azurys", source: "https://www.focal.com/products/azurys",
    cards: ["gtin-03544058727160"] },
  { key: "silva", brand: "Meze Audio", model: "105 Silva", source: "https://mezeaudio.com/pages/105-silva",
    cards: ["gtin-00698596028715"] },
  { key: "utopia", brand: "Focal", model: "Utopia", source: "https://www.focal.com/products/utopia",
    cards: ["focal-utopia-2022"] },
  { key: "hd820", brand: "Sennheiser", model: "HD 820", source: "https://us.sennheiser-hearing.com/products/hd-820",
    cards: ["gtin-04044155223194", "gtin-00615104300439"] },
  { key: "her9", brand: "HIFIMAN", model: "HE-R9", source: "https://hifiman.com/products/he-r9",
    cards: ["hifiman-he-r9"] },
  { key: "wp9001", brand: "Audio-Technica", model: "ATH-WP900", source: "https://www.audio-technica.co.jp/product/ATH-WP900",
    cards: ["gtin-04961310152406"] },
  { key: "whh810", brand: "Sony", model: "WH-H810", source: "https://www.sony.jp/headphone/products/WH-H810/",
    cards: ["gtin-04548736100916"] },
  { key: "fa7", brand: "FiiO", model: "FA7", source: "https://www.fiio.com/fa7_picture",
    cards: ["fiio-fa7"] },
  { key: "ie900", brand: "Sennheiser", model: "IE 900", source: "https://eu.sennheiser-hearing.com/en-de/products/ie-900",
    cards: ["gtin-04044155253405", "gtin-00615104349728"] },
  { key: "wfc710n", brand: "Sony", model: "WF-C710N", source: "https://www.sony.jp/headphone/products/WF-C710N/",
    cards: ["gtin-04548736164260", "gtin-04548736164253"] },
];

const named = (item: Drawing) => ({ ...item, name: item.brand + " " + item.model,
  src: file(item.key.startsWith("sky-") ? item.key.replace("sky-", "sky/") : "collection/" + item.key) });
export const models = drawings.map(named);
export type Model = typeof models[number];

// Large drawings, 1254 px, in the order of the sign-in pages. The home guide shows two of them.
const large: Drawing[] = [
  { key: "susvara-unveiled", brand: "HIFIMAN", model: "SUSVARA UNVEILED", source: "https://eu.hifiman.com/products/susvara-unveiled",
    cards: ["gtin-06925624202972"] },
  { key: "sky-elite", brand: "Meze Audio", model: "Elite", source: "https://mezeaudio.com/pages/elite" },
  { key: "sky-hd660s2", brand: "Sennheiser", model: "HD 660S2", source: "https://uk.sennheiser-hearing.com/collections/all-products/products/hd-660s2",
    cards: ["gtin-04260752330374"] },
  { key: "sky-stellia", brand: "Focal", model: "Stellia", source: "https://www.focal.com/products/stellia" },
  { key: "sky-lcd3", brand: "Audeze", model: "LCD-3", source: "https://www.audeze.com/products/lcd-3" }
];
export const features = large.map(named);
const byCard = new Map([...models, ...features].flatMap(({ cards, src }) => cards?.map(id => [id, src] as const) ?? []));
/** The drawing of exactly this catalog variant, where one exists. A similar model never qualifies. */
export const drawingOf = (id: string) => byCard.get(id) ?? file("collection/" + id);

export function isInEar(key:string) {
  return key === "ie900" || key === "fa7" || key === "wfc710n";
}

/** The words under a generated drawing. Every surface that shows one takes them from here, so all of them say the same. */
export const drawingNote = (tr: boolean) => tr ? "Temsili görsel · Yapay zekâ" : "AI illustration";
