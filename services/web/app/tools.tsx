import { useEffect, useRef, useState } from "react";
import type { actions } from "./actions";
import { label } from "./catalogDesign";
import { Pending } from "./Pending";
import { AccountError, watchTopics } from "./account";

import { watchDisplay } from "./display";

import type { Workspace } from "./journey";
import { LocalTime, ProductLink, Reading } from "./Reading";
import c from "./studio.module.css";

function amount(micros: number, tr: boolean) {
  return (micros / 1_000_000).toLocaleString(tr ? "tr-TR" : "en-GB", {
    minimumFractionDigits:2, maximumFractionDigits:6
  }) + " USD";
}
const jobLabels = {
  Queued: ["Sırada", "Queued"], Running: ["Çalışıyor", "Running"],
  Interrupted: ["Yarıda kaldı", "Interrupted"], Completed: ["Tamamlandı", "Completed"],
  Cancelled: ["İptal edildi", "Cancelled"], Failed: ["Başarısız", "Failed"]
} as const;
const costLabels = {
  Reserved: ["Ayrıldı", "Reserved"], Settled: ["Sonuçlandı", "Settled"],
  Released: ["Serbest bırakıldı", "Released"], PartiallySettled: ["Kısmen sonuçlandı", "Partially settled"],
  ReconciliationRequired: ["Mutabakat bekliyor", "Awaiting reconciliation"]
} as const;

type Api = ReturnType<typeof actions>;
type Result<K extends keyof Api> = Api[K] extends (...args: never[]) => Promise<infer T> ? T : never;

function Sale({ total, currency, source, condition, url, tr }: {
  tr: boolean;
  total?: number | null; currency: string; source?: string | null; condition?: string | null; url?: string | null;
}) {
  if (total == null || !source) return null;
  return <> {total} {currency} ({label("condition", condition ?? "unknown", tr)}) {url
    ? <a href={url} rel="noreferrer">{source}</a> : source}</>;
}

type Selection = { id:string; close?: () => void };

export function AccountTools({ api, premium, target, dashboard, onUnread, reading }: {
  reading: { current:{id:string; tag:string} | null };
  api: Api; premium: boolean; target: Workspace; dashboard: boolean; onUnread: (count: number) => void
}) {
  const { area, ids, page: market } = target;
  const tr = market.lang === "tr";
  const archive = area === "history";
  const watch = area === "watches";
  const inbox = area === "notifications";
  const [sessions, setSessions] = useState<Result<"sessions">>();
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<Result<"history">>();
  const [secret, setSecret] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [watches, setWatches] = useState<Result<"watches">>();
  const [notes, setNotes] = useState<Result<"notifications">>();
  const [checking, setChecking] = useState(false);
  const [library, setLibrary] = useState<Result<"library">>();
  const [job, setJob] = useState<Result<"job">>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const selected = useRef<Selection | null>(null);
  function clearJob() {
    reading.current = null;
    setEvidenceMissing(false);
    selected.current?.close?.();
    if (selected.current) api.stop(selected.current.id);
    selected.current = null;
    setJob(undefined);
  }

  useEffect(() => {
    const previous = reading.current;
    if (premium && previous && previous.tag === api.scopeTag) void run(() => show(previous.id));
    return () => {
      selected.current?.close?.();
      if (selected.current) api.stop(selected.current.id);
      selected.current = null;
    };
  }, [api,premium,reading]);

  function failed(error: unknown) {
    if (api.signal.aborted) return;
    if (error instanceof AccountError) {
      if (error.status === 429 && error.retryAfter) return setNotice(tr ? error.retryAfter + " saniye sonra dene." : "Retry in " + error.retryAfter + " seconds.");
      if (error.status === 409) return setNotice(tr ? "Devam etmek için bölümü yenile." : "Refresh this section before continuing.");
      if (error.status === 404) return setNotice(tr ? "Bu kayda ulaşılamıyor." : "This record is unavailable.");
      if (error.status === 422) return setNotice(tr ? "Girilen değerleri kontrol et." : "Check the submitted values.");
    }
    setNotice(tr ? "İstek tamamlanamadı. Yeniden dene." : "Request failed. Try again.");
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
    if (!window.confirm(tr ? "İstek silinsin mi? Mevcut ücretler geçerli kalır." : "Delete this request? Existing charges still count.")) return;
    try { await api.eraseHistory(id); }
    catch (error) {
      if (!(error instanceof AccountError && error.status === 404)) throw error;
    }
    if (selected.current?.id === id) clearJob();
    setLibrary(undefined);
    await requests(true);
  }

  const notificationSequence = useRef(0);
  async function alerts() {
    const sequence = ++notificationSequence.current;
    setChecking(false);
    setWatches(undefined);
    setNotes(undefined);
    const [rows, notifications] = await Promise.all([api.watches(), api.notifications()]);
    if (api.signal.aborted || sequence !== notificationSequence.current) return;
    setWatches(rows);
    setNotes(notifications);
    onUnread(notifications.filter(n => !n.read).length);
  }

  async function loadLibrary(before?: string) {
    setLibrary(undefined);
    setLibrary(await api.library(before));
  }

  const [evidenceMissing, setEvidenceMissing] = useState(false);
  function display(selection: Selection, first: Result<"readJob">, started: number) {
    if (api.signal.aborted || selected.current !== selection) return;
    const { job: row } = first;
    if (row.state !== "Completed") { setJob(row); return; }
    const summary = { ...row, report:null, reassessment:undefined };
    setJob(summary);
    if (api.scopeTag) reading.current = { id:row.id, tag:api.scopeTag };
    let initial = true;
    selection.close = watchDisplay(async () => {
      if (initial) {
        initial = false;
        return {job:row,remaining:first.remaining - Math.max(0,performance.now()-started)};
      }
      const next = await api.readJob(row.id);
      if (next.job.state !== "Completed" || next.job.operation !== row.operation)
        throw new AccountError(502);
      return next;
    }, (result,error) => {
      if (api.signal.aborted || selected.current !== selection) return;
      if (error instanceof AccountError && [401,403,404].includes(error.status)) {
        clearJob();
        failed(error);
        return;
      }
      setEvidenceMissing(!result && !!error);
      setJob(result?.job ?? summary);
    });
  }

  async function show(id: string) {
    clearJob();
    const subscription = { id };
    selected.current = subscription;
    const started = performance.now();
    const first = await api.readJob(id);
    if (selected.current !== subscription || api.signal.aborted) return;
    display(subscription,first,started);
    const current = first.job;
    if (current.state !== "Running" && current.state !== "Queued") return;
    void api.follow(id, event => {
      const state = event.state;
      if (state === "Created" || state === "Authorized") return;
      if (selected.current === subscription) setJob(row => row?.id === id ? { ...row, sequence: event.sequence, state } : row);
    }, current.sequence).then(async () => {
      if (selected.current !== subscription) return;
      const started = performance.now();
      display(subscription,await api.readJob(id),started);
    }).catch(error => { if (selected.current === subscription && error?.name !== "AbortError") failed(error); });
  }

  useEffect(() => {
    if (!premium || dashboard) return;
    const sequence = ++notificationSequence.current;
    setChecking(true);
    void api.notifications().then(rows => {
      if (sequence !== notificationSequence.current || api.signal.aborted) return;
      onUnread(rows.filter(n => !n.read).length);
      if (inbox) setNotes(rows);
    }).catch(error => { if (sequence === notificationSequence.current && inbox) failed(error); })
      .finally(() => { if (sequence === notificationSequence.current && !api.signal.aborted) setChecking(false); });
    if (archive && !reading.current) void run(() => loadLibrary());
    if (watch) void run(async () => setWatches(await api.watches()));
    return () => { notificationSequence.current++; };
  }, [api, premium, dashboard, inbox, watch, archive, onUnread]);

  const waiting = job?.state === "Queued" || job?.state === "Running";
  const topicName = (value:typeof watchTopics[number]) => ({
    price:tr ? "Fiyat" : "Price", restock:tr ? "Stok" : "Restock", alternative:tr ? "Alternatif" : "Alternative",
    launch:tr ? "Çıkış" : "Launch", update:tr ? "Güncelleme" : "Update", issue:tr ? "Sorun" : "Issue",
    firmware:tr ? "Donanım yazılımı" : "Firmware", "promotion-start":tr ? "İndirim başlangıcı" : "Promotion starts",
    "promotion-end":tr ? "İndirim sonu" : "Promotion ends"
  })[value];
  return <>
    {(busy || checking || waiting) && <Pending tr={tr} compact/>}
    {(dashboard || area === "security") && <div className={c.block}>
    <h2>{tr ? "Cihazlar ve oturumlar" : "Devices and sessions"}</h2>
    <button disabled={busy} onClick={() => void run(() => list(1))}>{tr ? "Oturumları göster" : "List sessions"}</button>
    {sessions && <>
      {!sessions.items.length && <p>{tr ? "Etkin oturum bulunamadı." : "No active sessions."}</p>}
      {sessions.items.map((row, index) => <p key={index}>
        {row.current ? tr ? "Bu oturum" : "Current session" : tr ? "Diğer oturum" : "Other session"} {row.issuedAt ? <LocalTime value={row.issuedAt} tr={tr}/> : tr ? "Başlangıç bilinmiyor" : "Unknown start"} / <LocalTime value={row.expiresAt} tr={tr}/>
      </p>)}
      {sessions.hasMore && <button disabled={busy} onClick={() => void run(() => list(page + 1))}>{tr ? "Sonraki oturumlar" : "Next sessions"}</button>}
    </>}
    <button disabled={busy} onClick={() => {
      if (window.confirm(tr ? "Tüm oturumlar ve bekleyen girişler kapatılsın mı?" : "Sign out everywhere and close pending sign-ins?")) void run(() => api.leave("all"));
    }}>{tr ? "Tüm oturumları kapat" : "Sign out everywhere"}</button>
    <button className={c.danger} disabled={busy} onClick={() => {
      if (window.confirm(tr ? "Hesap ve özel geçmiş kalıcı olarak silinsin mi?" : "Permanently delete this account and its private history?")) void run(() => api.leave("erase"));
    }}>{tr ? "Hesabı sil" : "Delete account"}</button>
    <h2>{tr ? "İki adımlı doğrulama" : "Two-step verification"}</h2>
    <button disabled={busy} onClick={() => void run(async () => {
      setCodes([]);
      setSecret("");
      setSecret(await api.setup());
    })}>{tr ? "Doğrulayıcı kur" : "Set up authenticator"}</button>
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
      <p>{tr ? "Anahtarı doğrulayıcıya gir. Onaylayınca diğer oturumlar kapanır." : "Enter this key in your authenticator. Confirming signs out other sessions."}</p>
      <code data-enrollment="">{secret}</code>
      <label>{tr ? "Kurulum kodu" : "Setup code"} <input name="code" required pattern="[0-9]{6}" autoComplete="one-time-code" /></label>
      <button disabled={busy}>{tr ? "Doğrulayıcıyı onayla" : "Confirm authenticator"}</button>
    </form>}
    {codes.length > 0 && <>
      <p>{tr ? "Kodları sakla. Yalnızca bir kez gösterilir." : "Keep these single-use codes safe. They appear only once."}</p>
      {codes.map((value, i) => <code key={i} data-recovery="">{value} </code>)}
      <button onClick={() => setCodes([])}>{tr ? "Kurtarma kodlarını gizle" : "Hide recovery codes"}</button>
    </>}
    </div>}
    {(dashboard || area === "history") && <div className={c.block}>
    <button disabled={busy} onClick={() => void run(() => requests(true))}>{tr ? "İstek geçmişi" : "Request history"}</button>
    {history?.items.map(item => <p key={item.id}>{tr ? item.operation === "research" ? "Araştırma" : "Asistan" : item.operation} <LocalTime value={item.createdAt} tr={tr}/>
      <button disabled={busy} onClick={() => void run(() => erase(item.id))}>{tr ? "İsteği sil" : "Delete request"}</button></p>)}
    {history?.more && <button disabled={busy} onClick={() => void run(() => requests(false))}>{tr ? "Sonraki istekler" : "Next requests"}</button>}
    {history && !history.items.length && <p>{tr ? "Geçmiş boş." : "No requests."}</p>}
    </div>}
    {premium && <>
      {!!ids.length && <div className={c.links}>{ids.map(id => <ProductLink key={id} id={id} page={market} resolve/>)}</div>}
      {(dashboard || watch || inbox) && <div className={c.block}>
      <button disabled={busy} onClick={() => void run(alerts)}>{tr ? "Takip ve bildirimleri getir" : "List watches and notifications"}</button>
      {(dashboard || watch) && <>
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
        <label>{tr ? "Takip edilen model" : "Watched variant"} <input name="variant" defaultValue={ids[0]} required /></label>
        <label>{tr ? "Takip konusu" : "Watch topic"} <select name="topic">{watchTopics.map(t => <option key={t} value={t}>{topicName(t)}</option>)}</select></label>
        <label>{tr ? "Pazar" : "Market"} <input name="market" defaultValue={market.market} required /></label>
        <label>{tr ? "Teslimat ülkesi" : "Delivery country"} <input name="shipTo" defaultValue={market.shipTo} required /></label>
        <label>{tr ? "Para birimi" : "Currency"} <input name="currency" defaultValue={market.currency} required /></label>
        <label>{tr ? "Teslimat dahil en yüksek fiyat" : "Maximum delivered price"} <input name="maximum" type="number" step="0.0001" /></label>
        <label>{tr ? "Satıcı" : "Seller"} <input name="seller" /></label>
        <label>{tr ? "Alternatif" : "Alternative"} <input name="alternative" /></label>
        <button disabled={busy}>{tr ? "Takibi kaydet" : "Save watch"}</button>
      </form>
      {watches && !watches.length && <p>{tr ? "Henüz takip yok." : "No watches yet."}</p>}
      {watches?.map(row => <p key={row.id}><ProductLink id={row.variantId} page={market} target={row.destination}/> · {row.destination.market} / {row.destination.shipTo} · {row.destination.currency} {topicName(row.topic)} {row.paused ? tr ? "Duraklatıldı" : "Paused" : tr ? "Etkin" : "Active"}
        <button disabled={busy} onClick={() => void run(async () => {
          await api.removeWatch(row.id);
          await alerts();
        })}>{tr ? "Takibi kaldır" : "Remove watch"}</button></p>)}
      </>}
      {(dashboard || inbox) && <>
      {notes && !notes.length && <p>{tr ? "Yeni bildirim yok." : "No notifications."}</p>}
      {notes?.map(row => <p key={row.id}><ProductLink id={row.variantId} page={market} target={row.destination}/> · {row.destination.market} / {row.destination.shipTo} · {row.destination.currency} {topicName(row.topic)} {row.occurredAt}
        <Sale {...row.details} tr={tr} currency={row.destination.currency} />
        {row.alternative && <>{" "}<ProductLink id={row.alternative} page={market} target={row.destination}/>
          <Sale tr={tr} currency={row.destination.currency} source={row.details.alternativeSource}
            condition={row.details.alternativeCondition} total={row.details.alternativeTotal} url={row.details.alternativeUrl} />
        </>}
        {!row.read && <button disabled={busy} onClick={() => void run(async () => {
          await api.markRead(row.id);
          await alerts();
        })}>{tr ? "Okundu işaretle" : "Mark read"}</button>}</p>)}
      </>}
      </div>}
      {(dashboard || archive) && <div className={c.block}>
      <button disabled={busy} onClick={() => void run(() => loadLibrary())}>{tr ? "Araştırma kütüphanesi" : "Research library"}</button>
      {library && !library.items.length && <p>{tr ? "Kütüphane boş." : "No reports yet."}</p>}
      {library && !library.allowance && <p>{tr ? "Bütçe alınamadı." : "Budget unavailable."}</p>}
      {library?.items.map(item => <p className={c.entry} key={item.id}>
        <LocalTime value={item.createdAt} tr={tr}/>
        {jobLabels[item.state][tr ? 0 : 1]}
        <button disabled={busy} onClick={() => void run(() => show(item.id))}>{tr ? "Araştırmayı aç" : "Read research"}</button></p>)}
      {library?.next && <button disabled={busy} onClick={() => void run(() => loadLibrary(library.next!))}>
        {tr ? "Sonraki araştırmalar" : "Next research page"}</button>}
      {library?.allowance && <>
        <dl className={c.limits}>
          <div><dt>{tr ? "Günlük bakiye" : "Daily balance"}</dt>
            <dd>{amount(library.allowance.dailyRemainingMicros, tr)}</dd></div>
          <div><dt>{tr ? "Aylık bakiye" : "Monthly balance"}</dt>
            <dd>{amount(library.allowance.monthlyRemainingMicros, tr)}</dd></div>
          <div><dt>{tr ? "Başlatılabilecek istek sayısı" : "Available slots"}</dt>
            <dd>{library.allowance.openSlots}</dd></div>
        </dl>
      </>}
      {job && <>
        <p>{tr ? "İstek durumu" : "Request status"} {jobLabels[job.state][tr ? 0 : 1]}</p>
        <p>{tr ? "Ücret durumu" : "Cost status"} {costLabels[job.cost.state][tr ? 0 : 1]}</p>
        <p>{tr ? "Kullanılan / üst sınır" : "Spent / ceiling"} · {job.cost.spentMicros == null ? "?" : amount(job.cost.spentMicros,tr)} / {amount(job.cost.ceilingMicros,tr)}</p>
        {job.state === "Completed" && <p role="status">{job.report ?
          (tr ? "Kaydedilen rapor" : "Saved report") : job.reassessment ?
          (tr ? "Güncel kaynaklar" : "Current evidence") : evidenceMissing ?
          (tr ? "Güncel kaynaklara ulaşılamıyor." : "Current evidence unavailable.") :
          (tr ? "Güncel veri yok." : "No current evidence.")}</p>}
        {job.report?.choices.map(c => <p key={c.variantId}><ProductLink id={c.variantId} page={market} target={c.offer?.destination}/> {c.reason}
          {c.offer && <Sale {...c.offer} tr={tr} currency={c.offer.destination.currency} />}</p>)}
        {job.report?.gaps.map((gap, i) => <p key={i}>{tr ? "Eksik" : "Missing"} {gap}</p>)}
        {job.reassessment && <Reading evidence={job.reassessment} page={market}/>}
        {(job.state === "Queued" || job.state === "Running") &&
          <button disabled={busy} onClick={() => void run(async () => {
            if (!window.confirm(tr ? "İstek iptal edilsin mi? Mevcut ücretler geçerli kalır." : "Cancel this request? Existing charges still count.")) return;
            await api.cancel(job.id);
            await show(job.id);
          })}>{tr ? "İsteği iptal et" : "Cancel request"}</button>}
      </>}
      </div>}
    </>}
    <p role="status">{notice}</p>
  </>;
}
