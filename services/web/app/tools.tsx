import { useEffect, useRef, useState } from "react";
import { providerNames, questionFrom, type actions } from "./actions";
import { AccountError, ReservationDeclined, preferenceOptions, watchTopics } from "./account";

type Api = ReturnType<typeof actions>;
type Result<K extends keyof Api> = Api[K] extends (...args: never[]) => Promise<infer T> ? T : never;

function Sale({ total, currency, source, condition, url }: {
  total?: number | null; currency: string; source?: string | null; condition?: string | null; url?: string | null;
}) {
  if (total == null || !source) return null;
  return <> {total} {currency} ({condition ?? "unknown"}) {url
    ? <a href={url} rel="noreferrer">{source}</a> : source}</>;
}

export function AccountTools({ api, premium }: { api: Api; premium: boolean }) {
  const [sessions, setSessions] = useState<Result<"sessions">>();
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<Result<"history">>();
  const [secret, setSecret] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [watches, setWatches] = useState<Result<"watches">>();
  const [notes, setNotes] = useState<Result<"notifications">>();
  const [deep, setDeep] = useState(false);
  const [library, setLibrary] = useState<Result<"library">>();
  const [job, setJob] = useState<Result<"job">>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const selected = useRef<{id: string} | null>(null);
  function clearJob() {
    if (selected.current) api.stop(selected.current.id);
    selected.current = null;
    setJob(undefined);
  }

  useEffect(() => () => { if (selected.current) api.stop(selected.current.id); }, [api]);

  function failed(error: unknown) {
    if (api.signal.aborted) return;
    if (error instanceof ReservationDeclined) return setNotice("Reservation declined. Refresh the library before trying again.");
    if (error instanceof AccountError) {
      if (error.status === 429 && error.retryAfter) return setNotice("Retry in " + error.retryAfter + " seconds.");
      if (error.status === 409) return setNotice("Refresh this section before continuing.");
      if (error.status === 404) return setNotice("This record is unavailable.");
      if (error.status === 422) return setNotice("Check the submitted values.");
    }
    setNotice("Request failed.");
  }

  async function run(action: () => Promise<void>) {
    if (busy || api.signal.aborted) return;
    setBusy(true);
    setNotice("");
    try { await action(); }
    catch (error) { failed(error); }
    finally { if (!api.signal.aborted) setBusy(false); }
  }

  async function list(page: number) {
    setSessions(undefined);
    setSessions(await api.sessions(page));
    setPage(page);
  }

  async function requests(restart: boolean) {
    setHistory(undefined);
    setHistory(await api.history(restart));
  }

  async function erase(id: string) {
    if (!window.confirm("Delete this request? Existing charges still count.")) return;
    try { await api.eraseHistory(id); }
    catch (error) {
      if (!(error instanceof AccountError && error.status === 404)) throw error;
    }
    if (selected.current?.id === id) clearJob();
    setLibrary(undefined);
    await requests(true);
  }

  async function alerts() {
    setWatches(undefined);
    setNotes(undefined);
    const [rows, notifications] = await Promise.all([api.watches(), api.notifications()]);
    setWatches(rows);
    setNotes(notifications);
  }

  async function loadLibrary(before?: string) {
    setLibrary(undefined);
    setLibrary(await api.library(before));
  }

  async function show(id: string) {
    clearJob();
    const subscription = { id };
    selected.current = subscription;
    const current = await api.job(id);
    if (selected.current !== subscription) return;
    setJob(current);
    if (current.state !== "Running" && current.state !== "Queued") return;
    void api.follow(id, event => {
      const state = event.state;
      if (state === "Created" || state === "Authorized") return;
      if (selected.current === subscription) setJob(row => row?.id === id ? { ...row, sequence: event.sequence, state } : row);
    }, current.sequence).then(async () => {
      if (selected.current !== subscription) return;
      const latest = await api.job(id);
      if (selected.current === subscription) setJob(latest);
    }).catch(error => { if (selected.current === subscription && error?.name !== "AbortError") failed(error); });
  }

  async function submitted(receipt: Promise<Result<"start">>) {
    const result = await receipt.catch(async error => {
      if (!(error instanceof AccountError) || error.status !== 409) throw error;
      await loadLibrary();
      setNotice("Review the current price and provider. Start a new request.");
    });
    if (!result) return;
    const { id } = result;
    setHistory(undefined);
    setLibrary(undefined);
    await show(id);
  }

  const ceiling = library?.allowance?.researchCeilingMicros;
  return <>
    <button disabled={busy} onClick={() => void run(() => list(1))}>List sessions</button>
    {sessions && <>
      {sessions.items.map((row, index) => <p key={index}>
        {row.current ? "Current session" : "Other session"} {row.issuedAt ?? "Unknown start"} / {row.expiresAt}
      </p>)}
      {sessions.hasMore && <button disabled={busy} onClick={() => void run(() => list(page + 1))}>Next sessions</button>}
    </>}
    <button disabled={busy} onClick={() => {
      if (window.confirm("Sign out everywhere and close pending sign-ins?")) void run(() => api.leave("all"));
    }}>Sign out everywhere</button>
    <button disabled={busy} onClick={() => {
      if (window.confirm("Permanently delete this account and its private history?")) void run(() => api.leave("erase"));
    }}>Delete account</button>
    <button disabled={busy} onClick={() => void run(async () => {
      setCodes([]);
      setSecret("");
      setSecret(await api.setup());
    })}>Set up authenticator</button>
    {secret && <form onSubmit={event => {
      event.preventDefault();
      const code = String(new FormData(event.currentTarget).get("code"));
      void run(async () => {
        const recovery = await api.confirm(code);
        setSecret("");
        setSessions(undefined);
        setCodes(recovery);
      });
    }}>
      <p>Enter this key in your authenticator. Confirming signs out other sessions.</p>
      <code data-enrollment="">{secret}</code>
      <label>Setup code <input name="code" required pattern="[0-9]{6}" autoComplete="one-time-code" /></label>
      <button disabled={busy}>Confirm authenticator</button>
    </form>}
    {codes.length > 0 && <>
      <p>Keep these single-use codes safe. They appear only once.</p>
      {codes.map((value, i) => <code key={i} data-recovery="">{value} </code>)}
      <button onClick={() => setCodes([])}>Hide recovery codes</button>
    </>}
    <button disabled={busy} onClick={() => void run(() => requests(true))}>Request history</button>
    {history?.items.map(item => <p key={item.id}>{item.operation} {item.createdAt}
      <button disabled={busy} onClick={() => void run(() => erase(item.id))}>Delete request</button></p>)}
    {history?.more && <button disabled={busy} onClick={() => void run(() => requests(false))}>Next requests</button>}
    {premium && <>
      <button disabled={busy} onClick={() => void run(alerts)}>List watches and notifications</button>
      <form onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const field = (key: string) => String(form.get(key) ?? "").trim();
        void run(async () => {
          await api.saveWatch({ variantId: field("variant"), topic: field("topic") as typeof watchTopics[number],
            maximum: field("maximum") ? Number(field("maximum")) : null,
            alternative: field("alternative") || null, seller: field("seller") || null,
            destination: { market: field("market").toUpperCase(), shipTo: field("shipTo").toUpperCase(),
              currency: field("currency").toUpperCase() } });
          await alerts();
        });
      }}>
        <label>Watched variant <input name="variant" required /></label>
        <label>Watch topic <select name="topic">{watchTopics.map(t => <option key={t}>{t}</option>)}</select></label>
        <label>Market <input name="market" required /></label>
        <label>Delivery country <input name="shipTo" required /></label>
        <label>Currency <input name="currency" required /></label>
        <label>Maximum delivered price <input name="maximum" type="number" step="0.0001" /></label>
        <label>Seller <input name="seller" /></label>
        <label>Alternative <input name="alternative" /></label>
        <button disabled={busy}>Save watch</button>
      </form>
      {watches?.map(row => <p key={row.id}>{row.variantId} {row.topic} {row.paused ? "Paused" : "Active"}
        <button disabled={busy} onClick={() => void run(async () => {
          await api.removeWatch(row.id);
          await alerts();
        })}>Remove watch</button></p>)}
      {notes?.map(row => <p key={row.id}>{row.variantId} {row.topic} {row.occurredAt}
        <Sale {...row.details} currency={row.destination.currency} />
        {row.alternative && <>{" "}{row.alternative}
          <Sale currency={row.destination.currency} source={row.details.alternativeSource}
            condition={row.details.alternativeCondition} total={row.details.alternativeTotal} url={row.details.alternativeUrl} />
        </>}
        {!row.read && <button disabled={busy} onClick={() => void run(async () => {
          await api.markRead(row.id);
          await alerts();
        })}>Mark read</button>}</p>)}
      <button disabled={busy} onClick={() => void run(() => loadLibrary())}>Research library</button>
      {library?.items.map(item => <p key={item.id}>{item.createdAt} {item.state}
        <button disabled={busy} onClick={() => void run(() => show(item.id))}>Read research</button></p>)}
      {library?.next && <button disabled={busy} onClick={() => void run(() => loadLibrary(library.next!))}>
        Next research page</button>}
      {library?.allowance && <>
        <p>Daily balance in USD millionths {library.allowance.dailyRemainingMicros}</p>
        <p>Monthly balance in USD millionths {library.allowance.monthlyRemainingMicros}</p>
        <form method="post" onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const operation = form.get("operation") === "research" ? "research" : "assistant";
          const allowance = library.allowance;
          if (!allowance) return;
          void run(async () => {
            const body = questionFrom(form);
            if (allowance.defaultProvider !== "local" && body.preferences?.some(p => p.importance !== "ignore")) {
              setNotice("Remove listening rules or wait for local processing.");
              return;
            }
            const request = api.quote(operation, body, allowance);
            const { route, ceilingMicros } = request.confirmation;
            const name = route === "local" ? "local processing" : providerNames[route];
            if (window.confirm("Reserve " + ceilingMicros + " USD millionths for " + name + "?"))
              await submitted(api.start(operation, request));
          });
        }}>
          <label>Request type <select name="operation" value={deep ? "research" : "assistant"}
            onChange={event => setDeep(event.target.value === "research")}>
            <option>assistant</option><option>research</option></select></label>
          {deep && !!library.allowance.providers?.length && <label>Research provider
            <select name="provider">
              <option value="">Default</option>
              {library.allowance.providers.map(id => <option key={id} value={id}>{providerNames[id]}</option>)}
            </select>
          </label>}
          <label>Language <select name="lang"><option>en</option><option>tr</option></select></label>
          <label>Question <textarea name="question" required /></label>
          <label>Variant IDs <input name="variants" /></label>
          <details>
            <summary>Delivery and listening preferences</summary>
            <label>Research market <input name="researchMarket" /></label>
            <label>Research delivery country <input name="researchShipTo" /></label>
            <label>Research currency <input name="researchCurrency" /></label>
            <label>Delivered budget <input name="budget" type="number" step="any" /></label>
            {Object.entries(preferenceOptions).map(([field, options]) => <div key={field}>
              <label>{field} priority <select name={field + "Priority"}>
                <option value="">No rule</option><option>prefer</option><option>must</option><option>ignore</option>
              </select></label>
              {field === "weight" ? <label>Maximum grams <input name={field} type="number" step="any" /></label> :
                <label>{field} value <select name={field}><option value="">Select</option>
                  {options.map(option => <option key={option}>{option}</option>)}
                </select></label>}
            </div>)}
          </details>
          <button disabled={busy || api.canRetry()}>Submit request</button>
        </form>
      </>}
      {api.canRetry() && <button disabled={busy} onClick={() => void run(() => submitted(api.retry()))}>
        Retry the same request</button>}
      {job && <>
        <p>Request status {job.state}</p>
        <p>Cost status {job.cost.state}</p>
        {job.report?.choices.map(c => <p key={c.variantId}>{c.variantId} {c.reason}
          {c.offer && <Sale {...c.offer} currency={c.offer.destination.currency} />}</p>)}
        {job.report?.gaps.map((gap, i) => <p key={i}>Missing {gap}</p>)}
        {job.reassessment && <p>Current evidence available</p>}
        {job.state === "Completed" && job.operation === "research" && ceiling &&
          <button disabled={busy || api.canRetry()} onClick={() => {
            if (window.confirm("Reserve " + ceiling + " USD millionths for a new report?"))
              void run(() => submitted(api.renew(job.id, ceiling)));
          }}>Refresh research</button>}
        {(job.state === "Queued" || job.state === "Running") &&
          <button disabled={busy} onClick={() => void run(async () => {
            if (!window.confirm("Cancel this request? Existing charges still count.")) return;
            await api.cancel(job.id);
            await show(job.id);
          })}>Cancel request</button>}
      </>}
    </>}
    <p role="status">{notice}</p>
  </>;
}
