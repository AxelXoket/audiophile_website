// Each end is an independent claim. One source pair must support the entire sorted set.
const connectors: Record<string, Record<string, [string, string]>> = {
  "device-plug": {
    "2.5mm": ["2,5 mm","2.5 mm"],
    "3.5mm": ["3,5 mm","3.5 mm"],
    "4.4mm": ["4,4 mm","4.4 mm"],
    "6.35mm": ["6,35 mm","6.35 mm"],
    "lightning": ["Lightning","Lightning"],
    "usb-a": ["USB-A","USB-A"],
    "usb-c": ["USB-C","USB-C"],
    "xlr-4": ["4 pin XLR","4 pin XLR"],
    "walkman-5pole": ["Walkman 5 kutuplu","Walkman 5-pole"]
  },
  "headphone-plug": {
    "2.5mm": ["2,5 mm","2.5 mm"],
    "2.5mm-lock": ["2,5 mm kilitli","2.5 mm locking"],
    "3.5mm": ["3,5 mm","3.5 mm"],
    "3.5mm-trrs": ["3,5 mm TRRS","3.5 mm TRRS"],
    "a2dc": ["A2DC","A2DC"],
    "dual-2.5mm": ["2 × 2,5 mm","2 × 2.5 mm"],
    "dual-3.5mm": ["2 × 3,5 mm","2 × 3.5 mm"],
    "dual-3.5mm-trs": ["2 × 3,5 mm TRS","2 × 3.5 mm TRS"],
    "dual-3.5mm-ts": ["2 × 3,5 mm TS","2 × 3.5 mm TS"],
    "dual-a2dc": ["2 × A2DC","2 × A2DC"],
    "fixed": ["Sabit kablo","Fixed cable"],
    "mmcx": ["MMCX","MMCX"],
    "usb-c": ["USB-C","USB-C"],
    "mini-xlr": ["Mini XLR","Mini XLR"],
    "mini-xlr-3": ["3 pin mini XLR","3-pin mini XLR"],
    "dual-mini-xlr-4": ["2 × 4 pin mini XLR","2 × 4-pin mini XLR"],
    "lemo": ["LEMO","LEMO"],
    "dual-3.5mm-lock": ["2 × 3,5 mm kilitli","2 × 3.5 mm locking"],
    "2pin-0.78mm": ["0,78 mm iki pin","0.78 mm two-pin"],
    "2pin-0.78mm-recessed": ["0,78 mm girintili iki pin","0.78 mm recessed two-pin"],
    "ath-im-2pin": ["Audio-Technica IM iki pin","Audio-Technica IM two-pin"],
    "sennheiser-ie-pro": ["Sennheiser IE 400/500 PRO","Sennheiser IE 400/500 PRO"],
    "sennheiser-ie40-pro": ["Sennheiser IE 40 PRO","Sennheiser IE 40 PRO"],
    "sony-ex-screw": ["Sony EX vidalı","Sony EX screw-lock"],
    "dual-sennheiser-2pin": ["2 × Sennheiser iki pin","2 × Sennheiser two-pin"],
    "odu": ["ODU","ODU"],
    "dual-2.5mm-lock": ["2 × 2,5 mm kilitli","2 × 2.5 mm locking"]
  },
  "wireless": {
    "bluetooth": ["Bluetooth","Bluetooth"],
    "infrared": ["Kızılötesi","Infrared"],
    "radio": ["Radyo frekansı","Radio frequency"]
  }
};

export const isConnection = (kind: string) => typeof kind === "string" && Object.hasOwn(connectors, kind);

export function connectorLabel(kind: string, label: unknown, tr: boolean) {
  if (!isConnection(kind) || typeof label !== "string" || label.length > 96) return null;
  const codes = label.split("+");
  const options = connectors[kind];
  if (codes.length > 6 || codes.some((code, i) =>
    !Object.hasOwn(options, code) || i > 0 && codes[i-1] >= code)) return null;
  return codes.map(code => options[code][tr ? 0 : 1]).join(" / ");
}
