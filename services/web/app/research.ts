import { createParser } from "eventsource-parser";
import type { components } from "./accounts.generated";
import { AccountError } from "./account.ts";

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

// One read subscription. Resume only a complete event, never submit paid work here.
export async function watchJob(id: string, signal: AbortSignal, onStatus: (item: Progress) => void,
  send: typeof fetch = fetch, after = 0) {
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
  async function snapshot() {
    const res = await read(false);
    if (res.status !== 200) throw new AccountError(res.status);
    if (res.headers.get("content-type")?.split(";")[0] !== "application/json") throw new AccountError(502);
    const item = status(await res.json(), id);
    signal.throwIfAborted();
    onStatus(item);
    after = item.sequence;
    return terminal.has(item.state);
  }
  for (let attempt = 0; attempt < 4; attempt++) {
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
            if (event.event !== "status" || row?.type !== "status" || !row.data ||
              row.eventId !== event.id || event.id !== id + ":" + row.sequence) throw new AccountError(502);
            const item = status({ id: row.id, sequence: row.sequence, state: row.data.state }, id);
            if (item.sequence <= after) return;
            if (item.sequence !== after + 1) { gap = true; return; }
            after = item.sequence;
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
    if (attempt < 3) await new Promise<void>((resolve, reject) => {
      const cancel = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", cancel);
        resolve();
      }, 250 * 2 ** attempt);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }
  throw new AccountError(503);
}
