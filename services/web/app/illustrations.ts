import art0 from "./assets/collection/clearmg/hero.png";
import art1 from "./assets/collection/hd599/hero.png";
import art2 from "./assets/collection/wh1000xm5/hero.png";
import art3 from "./assets/collection/awkt1/hero.png";
import art4 from "./assets/collection/elite/hero.png";
import art5 from "./assets/collection/celestee/hero.png";
import art6 from "./assets/collection/meze/hero.png";
import art7 from "./assets/collection/sony/hero.png";
import art8 from "./assets/collection/bathys/hero.png";
import art9 from "./assets/collection/lcd3/hero.png";
import art10 from "./assets/collection/hd600/hero.png";
import art11 from "./assets/collection/stellia/hero.png";
import art12 from "./assets/collection/hd/hero.png";
import art13 from "./assets/collection/ft13/hero.png";
import art14 from "./assets/collection/poet/hero.png";
import art15 from "./assets/collection/dt/hero.png";
import art16 from "./assets/collection/classics/hero.png";
import art17 from "./assets/collection/ch720/hero.png";
import art18 from "./assets/collection/azur/hero.png";
import art19 from "./assets/collection/silva/hero.png";
import art20 from "./assets/collection/utopia/hero.png";
import art21 from "./assets/collection/hd820/hero.png";
import art22 from "./assets/collection/her9/hero.png";
import art23 from "./assets/collection/wp9001/hero.png";
import art24 from "./assets/collection/whh810/hero.png";
import art25 from "./assets/collection/fa7/hero.png";
import art26 from "./assets/collection/ie900/hero.png";
import art27 from "./assets/collection/wfc710n/hero.png";

// Representative drawings. The references identify models, not licensed photography.
export const models = [
  { src: art0, key: "clearmg", name: "Focal Clear MG", source: "https://www.focal.com/products/clear-mg" },
  { src: art1, key: "hd599", name: "Sennheiser HD 599", source: "https://us.sennheiser-hearing.com/products/hd-599" },
  { src: art2, key: "wh1000xm5", name: "Sony WH-1000XM5", source: "https://www.sony.jp/headphone/products/WH-1000XM5/" },
  { src: art3, key: "awkt1", name: "Audio-Technica ATH-AWKT", source: "https://www.audio-technica.co.jp/product/ATH-AWKT" },
  { src: art4, key: "elite", name: "Meze Audio Elite", source: "https://mezeaudio.com/pages/elite" },
  { src: art5, key: "celestee", name: "Focal Celestee", source: "https://www.focal.com/products/celestee" },
  { src: art6, key: "meze", name: "Meze Audio 109 PRO", source: "https://mezeaudio.com/pages/109-pro" },
  { src: art7, key: "sony", name: "Sony WH-1000XM6", source: "https://www.sony.jp/headphone/products/WH-1000XM6/" },
  { src: art8, key: "bathys", name: "Focal Bathys", source: "https://www.focal.com/products/bathys" },
  { src: art9, key: "lcd3", name: "Audeze LCD-3", source: "https://www.audeze.com/products/lcd-3" },
  { src: art10, key: "hd600", name: "Sennheiser HD 600", source: "https://us.sennheiser-hearing.com/products/hd-600" },
  { src: art11, key: "stellia", name: "Focal Stellia", source: "https://www.focal.com/products/stellia" },
  { src: art12, key: "hd", name: "Sennheiser HD 800 S", source: "https://us.sennheiser-hearing.com/products/hd-800-s" },
  { src: art13, key: "ft13", name: "FiiO FT13", source: "https://www.fiio.com/ft13_picture" },
  { src: art14, key: "poet", name: "Meze Audio Poet", source: "https://mezeaudio.com/pages/poet" },
  { src: art15, key: "dt", name: "beyerdynamic DT 770 PRO", source: "https://global.beyerdynamic.com/p/dt-770-pro-80-ohm" },
  { src: art16, key: "classics", name: "Meze Audio 99 CLASSICS 2ND GEN", source: "https://mezeaudio.com/pages/99-classics-v2" },
  { src: art17, key: "ch720", name: "Sony WH-CH720N", source: "https://www.sony.jp/headphone/products/WH-CH720N/" },
  { src: art18, key: "azur", name: "Focal Azurys", source: "https://www.focal.com/products/azurys" },
  { src: art19, key: "silva", name: "Meze Audio 105 Silva", source: "https://mezeaudio.com/pages/105-silva" },
  { src: art20, key: "utopia", name: "Focal Utopia", source: "https://www.focal.com/products/utopia" },
  { src: art21, key: "hd820", name: "Sennheiser HD 820", source: "https://us.sennheiser-hearing.com/products/hd-820" },
  { src: art22, key: "her9", name: "HIFIMAN HE-R9", source: "https://hifiman.com/products/he-r9" },
  { src: art23, key: "wp9001", name: "Audio-Technica ATH-WP900", source: "https://www.audio-technica.co.jp/product/ATH-WP900" },
  { src: art24, key: "whh810", name: "Sony WH-H810", source: "https://www.sony.jp/headphone/products/WH-H810/" },
  { src: art25, key: "fa7", name: "FiiO FA7", source: "https://www.fiio.com/fa7_picture" },
  { src: art26, key: "ie900", name: "Sennheiser IE 900", source: "https://eu.sennheiser-hearing.com/en-de/products/ie-900" },
  { src: art27, key: "wfc710n", name: "Sony WF-C710N", source: "https://www.sony.jp/headphone/products/WF-C710N/" },
] as const;

export function isInEar(key:string) {
  return key === "ie900" || key === "fa7" || key === "wfc710n";
}
