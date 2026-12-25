import { condition, secureLink } from "./catalog.ts";
import { createParser } from "eventsource-parser";
import type { components } from "./accounts.generated";
import { AccountError, check, destination, exact, identifier, integer, member, object, researchId, unique, validDate } from "./account.ts";

type Job = components["schemas"]["JobStatus"];
export const states = ["Queued", "Running", "Completed", "Failed", "Interrupted", "Cancelled"];
// Reports stored before listing conditions have neither field.
export function saleContext(state: unknown, url: unknown) {
  return state == null ? url == null : condition(state) && (url == null || secureLink(url));
}

function adviceOffer(offer: unknown) {
  return offer == null || (object(offer) && identifier(offer.source) && destination(offer.destination) &&
    typeof offer.total === "number" && Number.isFinite(offer.total) && offer.total >= 0 &&
    typeof offer.observedAt === "string" && validDate(offer.observedAt) &&
    typeof offer.validUntil === "string" && validDate(offer.validUntil) && saleContext(offer.condition, offer.url));
}

function proofs(list: unknown) {
  return Array.isArray(list) && list.length > 0 && list.every(proof =>
    typeof proof?.source === "string" && proof.source.trim() && secureLink(proof.url) &&
    typeof proof.observedAt === "string" && validDate(proof.observedAt) &&
    typeof proof.expiresAt === "string" && validDate(proof.expiresAt) &&
    (proof.license === undefined || typeof proof.license === "string"));
}

function validIssueGroups(indices: unknown, count: number) {
  return Array.isArray(indices) && indices.length <= count && unique(indices) &&
    indices.every(index => integer(index) && index < count);
}

function evidenceItem(row: unknown) {
  const fields = ["variantId", "offer", "facts", "opinions", "measurements", "issueGroups"];
  if (!object(row) || !exact(row, "fit" in row ? [...fields, "fit"] : fields)) return false;
  const { variantId, offer, facts, opinions, measurements, issueGroups } = row;
  if (!researchId(variantId)) return false;
  if (!adviceOffer(offer)) return false;
  return Array.isArray(facts) && facts.length <= 5 && facts.every(f =>
      typeof f?.kind === "string" && typeof f.unit === "string" &&
      (f.label === null || typeof f.label === "string") && (f.number === null || Number.isFinite(f.number)) &&
      proofs(f.proofs)) &&
    exact(opinions, ["truncated", "groups"]) && typeof opinions.truncated === "boolean" &&
    Array.isArray(opinions.groups) && opinions.groups.length <= 120 && opinions.groups.every(g =>
      typeof g?.field === "string" && typeof g.topic === "string" && typeof g.setting === "string" &&
      integer(g.positive) && integer(g.negative) && integer(g.mixed) && proofs(g.references)) &&
    exact(measurements, ["truncated", "series"]) && typeof measurements.truncated === "boolean" &&
    Array.isArray(measurements.series) && measurements.series.length <= 9 && measurements.series.every(set =>
      typeof set?.kind === "string" && typeof set.unit === "string" &&
      [set.setup?.rig, set.setup?.method, set.setup?.methodVersion, set.setup?.channel].every(s => typeof s === "string") &&
      (set.uncertainty === null || Number.isFinite(set.uncertainty) && set.uncertainty >= 0) &&
      Array.isArray(set.samples) && set.samples.every((v: {hz:number; value:number}) => Number.isFinite(v?.hz) && Number.isFinite(v.value)) &&
      Array.isArray(set.incompatibleWith) && set.incompatibleWith.every(researchId) && proofs(set.proofs)) &&
    validIssueGroups(issueGroups, opinions.groups.length) &&
    (offer !== null || facts.length > 0 || opinions.groups.length > 0 || measurements.series.length > 0);
}

export function validateJob(row: Job, id: string) {
  const cost = row?.cost;
  check(row?.id === id && member(row.operation, ["research", "assistant"]) &&
    member(row.state, states) && integer(row.sequence, 3) && row.events === null &&
    cost && member(cost.state, ["Reserved", "Settled", "Released", "PartiallySettled", "ReconciliationRequired"]) &&
    integer(cost.ceilingMicros, 1) && (cost.spentMicros === null || integer(cost.spentMicros)));
  const { report, reassessment } = row;
  if (report !== null || reassessment !== undefined)
    check(row.state === "Completed" && cost.state === "Settled" && cost.spentMicros !== null &&
      cost.spentMicros <= cost.ceilingMicros);
  if (report !== null) {
    check(report && member(report.lang, ["en","tr"]) && Array.isArray(report.gaps) && report.gaps.length <= 12 &&
      report.gaps.every(g => member(g, ["price","measurement","evidence","availability","preferences"])) &&
      Array.isArray(report.choices) && report.choices.length <= 5 &&
      report.choices.every(c => identifier(c?.variantId) && adviceOffer(c.offer) && member(c.reason,
        ["catalog","reference","wireless","within-budget"])) &&
      unique(report.choices.map(c => c.variantId)));
  }
  if (reassessment !== undefined) {
    const items = reassessment?.items;
    check(row.operation === "research" && report === null && exact(reassessment, ["basis", "items"]) &&
      reassessment.basis === "current-evidence" &&
      Array.isArray(items) && items.length > 0 && items.length <= 5 &&
      items.every(evidenceItem) &&
      unique(items.map(i => "variantId" in i && i.variantId)));
  }
  return row;
}

type Event = components["schemas"]["JobEvent"];
type State = Event["data"]["state"];
type Progress = { id: string; sequence: number; state: State };
const active = new Set(["Created", "Authorized", "Queued", "Running"]);
const terminal = new Set(["Cancelled", "Interrupted", "Completed", "Failed"]);

function status(value: Progress, id: string) {
  if (value?.id !== id || !Number.isSafeInteger(value.sequence) || value.sequence < 1 ||
    (!active.has(value.state) && !terminal.has(value.state))) throw new AccountError(502);
  return { id, sequence: value.sequence, state: value.state };
}

const backoff = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const cancel = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => {
    signal.removeEventListener("abort", cancel);
    resolve();
  }, ms);
  signal.addEventListener("abort", cancel, { once: true });
});

// One read subscription. Resume only a complete event, never submit paid work here.
export async function watchJob(id: string, signal: AbortSignal, onStatus: (item: Progress) => void,
  send: typeof fetch = fetch, after = 0, pause = backoff) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ||
    !Number.isSafeInteger(after) || after < 0) throw new AccountError(422);
  const path = "/api/v1/research/" + id;
  async function read(stream: boolean) {
    const headers = new Headers({ Accept: stream ? "text/event-stream" : "application/json" });
    if (stream && after) headers.set("Last-Event-ID", id + ":" + after);
    const response = await send(path + (stream ? "/events" : ""), {
      method: "GET", headers, credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(stream ? 135000 : 10000)])
    });
    signal.throwIfAborted();
    if (!response.headers.get("cache-control")?.split(",").some(v => v.trim() === "no-store"))
      throw new AccountError(502);
    return response;
  }
  let delivered = 0;
  async function snapshot() {
    const res = await read(false);
    if (res.status !== 200) throw new AccountError(res.status);
    if (res.headers.get("content-type")?.split(";")[0] !== "application/json") throw new AccountError(502);
    const item = status(validateJob(await res.json(), id), id);
    signal.throwIfAborted();
    // A bad initial cursor can exceed the server sequence. Only committed deliveries set a floor.
    if (item.sequence <= delivered) return false;
    delivered = after = item.sequence;
    onStatus(item);
    return terminal.has(item.state);
  }
  for (let attempt = 0; attempt <= 5; attempt++) {
    signal.throwIfAborted();
    try {
      const res = await read(true);
      if (res.status === 204) return;
      if (res.status === 410) {
        await res.body?.cancel();
        if (await snapshot()) return;
      } else {
        if (res.status !== 200) throw new AccountError(res.status);
        if (!res.body || res.headers.get("content-type")?.split(";")[0] !== "text/event-stream")
          throw new AccountError(502);
        const reader = res.body.pipeThrough(new TextDecoderStream("utf-8", { fatal: true })).getReader();
        let final = false, gap = false, buffered = 0;
        const parser = createParser({
          onError() { throw new AccountError(502); },
          onComment() { buffered = 0; },
          onEvent(event) {
            buffered = 0;
            signal.throwIfAborted();
            if (gap || final) return;
            const row: Event = JSON.parse(event.data);
            if (!exact(row, ["id", "eventId", "sequence", "type", "time", "data"]) ||
              typeof row.time !== "string" || !validDate(row.time) || event.event !== "status" || row?.type !== "status" || !row.data ||
              row.eventId !== event.id || event.id !== id + ":" + row.sequence) throw new AccountError(502);
            const item = status({ id: row.id, sequence: row.sequence, state: row.data.state }, id);
            if (item.sequence <= after) return;
            if (item.sequence !== after + 1) { gap = true; return; }
            delivered = after = item.sequence;
            final = terminal.has(item.state);
            onStatus(item);
          }
        });
        try {
          while (!final && !gap) {
            const { done, value } = await reader.read();
            signal.throwIfAborted();
            if (done) break;
            buffered += value.length;
            if (buffered > 65536) throw new AccountError(502);
            parser.feed(value);
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
        if (final || (gap && await snapshot())) return;
      }
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof TypeError) && !(error instanceof DOMException && error.name === "TimeoutError")) throw error;
    }
    if (attempt < 5) await pause(1000 * 2 ** attempt, signal);
  }
  throw new AccountError(503);
}

// Catalog permissions can change before a proof expires. Limit each read to two checks.
export function evidenceLifetime(job: Job, now: number) {
  let end = now + 30_000;
  const stack: unknown[] = [job.report,job.reassessment];
  while (stack.length) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    for (const [key,value] of Object.entries(current)) {
      if (key === "validUntil" || key === "expiresAt") {
        if (typeof value !== "string" || !validDate(value)) return 0;
        end = Math.min(end,Date.parse(value));
      } else if (value && typeof value === "object") stack.push(value);
    }
  }
  return Math.max(0,end-now);
}
