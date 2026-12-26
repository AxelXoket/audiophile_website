import art0 from "./assets/collection/clearmg/hero.webp";
import art1 from "./assets/collection/hd599/hero.webp";
import art3 from "./assets/collection/awkt1/hero.webp";
import art4 from "./assets/collection/elite/hero.webp";
import art5 from "./assets/collection/celestee/hero.webp";
import art6 from "./assets/collection/meze/hero.webp";
import art7 from "./assets/collection/sony/hero.webp";
import art8 from "./assets/collection/bathys/hero.webp";
import art9 from "./assets/collection/lcd3/hero.webp";
import art11 from "./assets/collection/stellia/hero.webp";
import art12 from "./assets/collection/hd/hero.webp";
import art13 from "./assets/collection/ft13/hero.webp";
import art14 from "./assets/collection/poet/hero.webp";
import art15 from "./assets/collection/dt/hero.webp";
import art16 from "./assets/collection/classics/hero.webp";
import art17 from "./assets/collection/ch720/hero.webp";
import art18 from "./assets/collection/azur/hero.webp";
import art19 from "./assets/collection/silva/hero.webp";
import art20 from "./assets/collection/utopia/hero.webp";
import art21 from "./assets/collection/hd820/hero.webp";
import art22 from "./assets/collection/her9/hero.webp";
import art23 from "./assets/collection/wp9001/hero.webp";
import art24 from "./assets/collection/whh810/hero.webp";
import art25 from "./assets/collection/fa7/hero.webp";
import art26 from "./assets/collection/ie900/hero.webp";
import art27 from "./assets/collection/wfc710n/hero.webp";
import large0 from "./assets/collection/susvara-unveiled/hero.webp";
import large1 from "./assets/sky/elite/hero.webp";
import large2 from "./assets/sky/hd660s2/hero.webp";
import large3 from "./assets/sky/stellia/hero.webp";
import large4 from "./assets/sky/lcd3/hero.webp";

type Drawing = {
  src: string; key: string; brand: string; model: string; source: string;
  // Name the option when the same model name covers different hardware.
  option?: string;
  // Catalog variants of the exact option drawn: one per regional barcode, or the catalog's own code for a model without one.
  cards?: string[];
};

// Representative drawings. The references identify models, not licensed photography.
const drawings: Drawing[] = [
  { src: art0, key: "clearmg", brand: "Focal", model: "Clear MG", source: "https://www.focal.com/products/clear-mg",
    cards: ["gtin-03544052726152"] },
  { src: art1, key: "hd599", brand: "Sennheiser", model: "HD 599", source: "https://us.sennheiser-hearing.com/products/hd-599",
    cards: ["gtin-04044155207576", "gtin-00615104270992"] },
  { src: art3, key: "awkt1", brand: "Audio-Technica", model: "ATH-AWKT", source: "https://www.audio-technica.co.jp/product/ATH-AWKT",
    cards: ["gtin-04961310153212", "gtin-04961310153199"] },
  { src: art4, key: "elite", brand: "Meze Audio", model: "Elite", source: "https://mezeaudio.com/pages/elite",
    cards: ["gtin-00698596028814"] },
  { src: art5, key: "celestee", brand: "Focal", model: "Celestee", source: "https://www.focal.com/products/celestee",
    cards: ["gtin-03544054727164"] },
  { src: art6, key: "meze", brand: "Meze Audio", model: "109 PRO", source: "https://mezeaudio.com/pages/109-pro",
    cards: ["gtin-00615517935624"] },
  { src: art7, key: "sony", brand: "Sony", model: "WH-1000XM6", source: "https://www.sony.jp/headphone/products/WH-1000XM6/",
    cards: ["gtin-04548736176843"] },
  { src: art8, key: "bathys", brand: "Focal", model: "Bathys", source: "https://www.focal.com/products/bathys",
    cards: ["focal-bathys"] },
  { src: art9, key: "lcd3", brand: "Audeze", model: "LCD-3", source: "https://www.audeze.com/products/lcd-3",
    cards: ["gtin-00819343015028"] },
  { src: art11, key: "stellia", brand: "Focal", model: "Stellia", source: "https://www.focal.com/products/stellia",
    cards: ["gtin-03544053725062"] },
  { src: art12, key: "hd", brand: "Sennheiser", model: "HD 800 S", source: "https://us.sennheiser-hearing.com/products/hd-800-s",
    cards: ["gtin-04044155209280", "gtin-00615104273009"] },
  { src: art13, key: "ft13", brand: "FiiO", model: "FT13", source: "https://www.fiio.com/ft13_picture",
    cards: ["fiio-ft13"] },
  { src: art14, key: "poet", brand: "Meze Audio", model: "Poet", source: "https://mezeaudio.com/pages/poet",
    cards: ["gtin-00698596028593"] },
  { src: art15, key: "dt", brand: "beyerdynamic", model: "DT 770 PRO", option: "80 Ω", source: "https://global.beyerdynamic.com/p/dt-770-pro-80-ohm",
    cards: ["gtin-04010118474743"] },
  { src: art16, key: "classics", brand: "Meze Audio", model: "99 CLASSICS 2ND GEN", source: "https://mezeaudio.com/pages/99-classics-v2",
    cards: ["gtin-00698596028876"] },
  { src: art17, key: "ch720", brand: "Sony", model: "WH-CH720N", source: "https://www.sony.jp/headphone/products/WH-CH720N/",
    cards: ["gtin-04548736142411"] },
  { src: art18, key: "azur", brand: "Focal", model: "Azurys", source: "https://www.focal.com/products/azurys",
    cards: ["gtin-03544058727160"] },
  { src: art19, key: "silva", brand: "Meze Audio", model: "105 Silva", source: "https://mezeaudio.com/pages/105-silva",
    cards: ["gtin-00698596028715"] },
  { src: art20, key: "utopia", brand: "Focal", model: "Utopia", source: "https://www.focal.com/products/utopia",
    cards: ["focal-utopia-2022"] },
  { src: art21, key: "hd820", brand: "Sennheiser", model: "HD 820", source: "https://us.sennheiser-hearing.com/products/hd-820",
    cards: ["gtin-04044155223194", "gtin-00615104300439"] },
  { src: art22, key: "her9", brand: "HIFIMAN", model: "HE-R9", source: "https://hifiman.com/products/he-r9",
    cards: ["hifiman-he-r9"] },
  { src: art23, key: "wp9001", brand: "Audio-Technica", model: "ATH-WP900", source: "https://www.audio-technica.co.jp/product/ATH-WP900",
    cards: ["gtin-04961310152406"] },
  { src: art24, key: "whh810", brand: "Sony", model: "WH-H810", source: "https://www.sony.jp/headphone/products/WH-H810/",
    cards: ["gtin-04548736100916"] },
  { src: art25, key: "fa7", brand: "FiiO", model: "FA7", source: "https://www.fiio.com/fa7_picture",
    cards: ["fiio-fa7"] },
  { src: art26, key: "ie900", brand: "Sennheiser", model: "IE 900", source: "https://eu.sennheiser-hearing.com/en-de/products/ie-900",
    cards: ["gtin-04044155253405", "gtin-00615104349728"] },
  { src: art27, key: "wfc710n", brand: "Sony", model: "WF-C710N", source: "https://www.sony.jp/headphone/products/WF-C710N/",
    cards: ["gtin-04548736164260", "gtin-04548736164253"] },
];

const named = (item: Drawing) => ({ ...item, name: item.brand + " " + item.model });
export const models = drawings.map(named);
export type Model = typeof models[number];

// Large drawings, 1254 px, in the order of the sign-in pages. The home guide shows two of them.
const large: Drawing[] = [
  { src: large0, key: "susvara-unveiled", brand: "HIFIMAN", model: "SUSVARA UNVEILED", source: "https://eu.hifiman.com/products/susvara-unveiled",
    cards: ["gtin-06925624202972"] },
  { src: large1, key: "sky-elite", brand: "Meze Audio", model: "Elite", source: "https://mezeaudio.com/pages/elite" },
  { src: large2, key: "sky-hd660s2", brand: "Sennheiser", model: "HD 660S2", source: "https://uk.sennheiser-hearing.com/collections/all-products/products/hd-660s2",
    cards: ["gtin-04260752330374"] },
  { src: large3, key: "sky-stellia", brand: "Focal", model: "Stellia", source: "https://www.focal.com/products/stellia" },
  { src: large4, key: "sky-lcd3", brand: "Audeze", model: "LCD-3", source: "https://www.audeze.com/products/lcd-3" }
];
export const features = large.map(named);
/** The drawing of exactly this catalog variant, where one exists. A similar model never qualifies. */
export const drawingOf = (id: string) => [...models, ...features].find(model => model.cards?.includes(id));

export function isInEar(key:string) {
  return key === "ie900" || key === "fa7" || key === "wfc710n";
}

/** The words under a generated drawing. Every surface that shows one takes them from here, so all of them say the same. */
export const drawingNote = (tr: boolean) => tr ? "Temsili görsel · Yapay zekâ" : "AI illustration";
