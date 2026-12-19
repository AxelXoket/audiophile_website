import { productId } from "./catalog.ts";

const slot = "catalog.compare";
export const capacity = 5;

function validate(ids: string[]) {
  if (!Array.isArray(ids) || ids.length > capacity || new Set(ids).size !== ids.length)
    throw new RangeError("Invalid comparison");
  return ids.map(productId);
}

export function selection(store: Pick<Storage, "getItem" | "setItem">) {
  function read(): string[] {
    try { return validate(JSON.parse(store.getItem(slot) ?? "[]")); }
    catch { return []; }
  }
  function save(ids: string[]) {
    const valid = validate(ids);
    try { store.setItem(slot, JSON.stringify(valid)); }
    catch { /* Keep the current selection usable when storage is unavailable. */ }
    return valid;
  }
  return { read, save };
}

// Copies inherit session storage. Exchange tab identifiers only, never selected products.
export function distinguishTab(storage: Storage, channel: BroadcastChannel) {
  const name = "catalog.tab";
  const next = () => crypto.randomUUID();
  const instance = next();
  let tab = storage.getItem(name) ?? next();
  storage.setItem(name, tab);
  channel.onmessage = ({ data }) => {
    if (data?.tab !== tab || data.instance === instance) return;
    if (data.type === "probe") channel.postMessage({ type:"duplicate", tab, instance, to:data.instance });
    if (data.type === "duplicate" && data.to === instance) {
      tab = next();
      storage.setItem(name, tab);
    }
  };
  channel.postMessage({ type:"probe", tab, instance });
}
