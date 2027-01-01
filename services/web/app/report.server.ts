import { sections } from "./journey.ts";

const pages = ["catalog", "products", "compare", "login", "register", ...Object.keys(sections)];
const told = new WeakSet<object>();
const word = (value: unknown) => typeof value === "string" && /^\w{1,40}$/.test(value) ? value : undefined;

/** One line for a page that failed: its kind and the names of the error. The address, the words of the error and its stack stay out. start.mjs lets no other line through. */
export function report(error: unknown, request: Request) {
  // A visitor who leaves is no failure, and one error can pass here twice.
  if (request.signal.aborted || typeof error !== "object" || !error || told.has(error)) return;
  told.add(error);
  const page = new URL(request.url).pathname.split("/")[2] ?? "", names: unknown[] = [];
  for (let fault: unknown = error; names.length < 9 && typeof fault === "object" && fault;) {
    const { name, status, code, cause } = fault as { name?: unknown; status?: unknown; code?: unknown; cause?: unknown };
    names.push(word(name) ?? "Error", word(String(status ?? "")), word(code));
    fault = cause;
  }
  console.log(["Page failed:", pages.includes(page) ? page : "other", ...names].filter(Boolean).join(" "));
}
