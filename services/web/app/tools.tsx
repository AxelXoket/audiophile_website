import { useEffect, useRef, useState } from "react";
import type { actions } from "./actions";
import { browseUrl, label, money } from "./catalogDesign";
import { Pending, refusals, retryIn } from "./Pending";
import { AccountError, watchTopics } from "./account";

import { watchDisplay } from "./display";

import type { Workspace } from "./journey";
import { LocalTime, ProductLink, Reading } from "./Reading";
import s from "./atelier.module.css";
import c from "./studio.module.css";

function amount(micros: number, tr: boolean) {
  return (micros / 1_000_000).toLocaleString(tr ? "tr-TR" : "en-US", {
    style:"currency", currency:"USD", minimumFractionDigits:2, maximumFractionDigits:6
  });
}
// Hands a file to the browser's own download.
export function saveFile(file: Blob, name: string) {
  const link = document.createElement("a"), url = URL.createObjectURL(file);
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
// Why a model is in a saved report, and what the report could not find.
const reasonLabels = {
  catalog: ["Katalogdan", "From the catalog"], reference: ["Seçtiğin model", "A model you chose"],
  wireless: ["Kablosuz", "Wireless"], "within-budget": ["Bütçeye uygun", "Within budget"]
} as const;
const gapLabels = {
  price: ["Fiyat", "Price"], measurement: ["Ölçüm", "Measurement"], evidence: ["Kaynak", "Evidence"],
  availability: ["Stok", "Availability"], preferences: ["Tercihler", "Preferences"]
} as const;

type Api = ReturnType<typeof actions>;
type Result<K extends keyof Api> = Api[K] extends (...args: never[]) => Promise<infer T> ? T : never;

function Sale({ total, currency, source, condition, url, tr }: {
  tr: boolean;
  total?: number | null; currency: string; source?: string | null; condition?: string | null; url?: string | null;
}) {
  if (total == null || !source) return null;
  return <> · {money(total, currency, tr)} ({label("condition", condition ?? "unknown", tr)}) {url
    ? <a href={url} rel="noreferrer">{source}</a> : source}</>;
}

type Selection = { id:string; close?: () => void };

export function AccountTools({ api, premium, target, onUnread, reading, refused }: {
  reading: { current:{id:string; tag:string} | null };
  api: Api; premium: boolean; target: Workspace; onUnread: (count: number) => void; refused: (status: number) => void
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
  // After too many wrong setup codes this session can confirm no authenticator. Only a new sign-in can.
  const [spent, setSpent] = useState(false);
  // Whether two-step sign-in is on. Unknown until the server answers.
  const [factor, setFactor] = useState<boolean>();
  const [watches, setWatches] = useState<Result<"watches">>();
  const [notes, setNotes] = useState<Result<"notifications">>();
  const [checking, setChecking] = useState(false);
  const [library, setLibrary] = useState<Result<"library">>();
  const [job, setJob] = useState<Result<"job">>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [topic, setTopic] = useState<typeof watchTopics[number]>("price");
  // A section opens with its own list. Its button appears only when no read brought that list.
  const [missing, setMissing] = useState(false);
  // Unset until the confirmation has been opened once. After a cancel the first button takes the focus back.
  const [erasing, setErasing] = useState<boolean>();
  // The block of the security page that was used last. Its notice stands there, not at the end of the page.
  const [origin, setOrigin] = useState<"sessions" | "factor" | "erase">();
  const said = (block: typeof origin) => <p role="status">{origin === block ? notice : ""}</p>;
  async function listed<T>(read: Promise<T>) {
    try {
      const rows = await read;
      setMissing(false);
      return rows;
    } catch (error) {
      setMissing(true);
      throw error;
    }
  }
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
    // The page itself says what a refusal for an old sign-in asks for.
    if (error instanceof AccountError && error.status === 403) return refused(403);
    if (api.signal.aborted) return;
    if (error instanceof AccountError) {
      if (error.status === 429 && error.retryAfter) return setNotice(retryIn(error.retryAfter, tr));
      if (error.status === 409) return setNotice(tr ? "Devam etmek için sayfayı yenile." : "Reload the page to continue.");
      if (error.status === 404) return setNotice(tr ? "Bu kayda ulaşılamıyor." : "This record is unavailable.");
      if (error.status === 422) return setNotice(tr ? "Girilen değerleri kontrol et." : "Check the submitted values.");
    }
    setNotice(tr ? "İstek tamamlanamadı. Yeniden dene." : "Request failed. Try again.");
  }

  // A session that the server already closed cannot close the others or delete the account.
  const exit = (mode: "current" | "all" | "erase") => run(async () => {
    try { await api.leave(mode); }
    catch (error) {
      if (error instanceof AccountError && error.status === 401) refused(401);
      throw error;
    }
  });

  // The browser may refuse the clipboard. The text stays on the page to select by hand.
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(tr ? "Kopyalandı." : "Copied.");
    } catch { setNotice(tr ? "Kopyalanamadı. Elle seç." : "Could not copy. Select it by hand."); }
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
    setSessions(await listed(api.sessions(page)));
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
    await Promise.all([requests(true), library && loadLibrary()]);
  }

  const notificationSequence = useRef(0);
  // Each section reads only its own list, so the other one cannot take it away.
  async function alerts() {
    if (watch) {
      setWatches(undefined);
      return setWatches(await listed(api.watches()));
    }
    const sequence = ++notificationSequence.current;
    setChecking(false);
    setNotes(undefined);
    const notifications = await listed(api.notifications());
    if (api.signal.aborted || sequence !== notificationSequence.current) return;
    setNotes(notifications);
    onUnread(notifications.filter(n => !n.read).length);
  }

  async function loadLibrary(before?: string) {
    setLibrary(undefined);
    setLibrary(await listed(api.library(before)));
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
    // The request history stays behind its button. The export service refuses a sign-in older than five minutes.
    if (area === "security") void run(async () => {
      await list(1);
      // Without an answer the heading stands alone, and the setup stays in reach.
      setFactor(await api.twoStep().catch(() => undefined));
    });
  }, [api, area]);

  useEffect(() => {
    if (!premium) return;
    const sequence = ++notificationSequence.current;
    setChecking(true);
    void (inbox ? listed(api.notifications()) : api.notifications()).then(rows => {
      if (sequence !== notificationSequence.current || api.signal.aborted) return;
      onUnread(rows.filter(n => !n.read).length);
      if (inbox) setNotes(rows);
    }).catch(error => { if (sequence === notificationSequence.current && inbox) failed(error); })
      .finally(() => { if (sequence === notificationSequence.current && !api.signal.aborted) setChecking(false); });
    // An open report comes back first after a return to this tab.
    if (archive && reading.current) setMissing(true);
    else if (archive) void run(() => loadLibrary());
    if (watch) void run(async () => setWatches(await listed(api.watches())));
    return () => { notificationSequence.current++; };
  }, [api, premium, inbox, watch, archive, onUnread]);

  const waiting = job?.state === "Queued" || job?.state === "Running";
  const topicName = (value:typeof watchTopics[number]) => ({
    price:tr ? "Fiyat" : "Price", restock:tr ? "Stok" : "Restock", alternative:tr ? "Alternatif" : "Alternative",
    launch:tr ? "Çıkış" : "Launch", update:tr ? "Güncelleme" : "Update", issue:tr ? "Sorun" : "Issue",
    firmware:tr ? "Donanım yazılımı" : "Firmware", "promotion-start":tr ? "İndirim başlangıcı" : "Promotion starts",
    "promotion-end":tr ? "İndirim sonu" : "Promotion ends"
  })[value];
  // What a notification reports. An offer met the watch, or the maker and a seller announced something for a time.
  const happened = (value:typeof watchTopics[number]) => ({
    price:tr ? "Fiyat hedefine indi" : "The price reached your target", restock:tr ? "Yeniden stokta" : "Back in stock",
    alternative:tr ? "Alternatif daha ucuz" : "The alternative costs less", launch:tr ? "Çıkış duyuruldu" : "Launch announced",
    update:tr ? "Güncelleme duyuruldu" : "Update announced", issue:tr ? "Sorun duyuruldu" : "Issue announced",
    firmware:tr ? "Donanım yazılımı duyuruldu" : "Firmware announced",
    "promotion-start":tr ? "İndirim başlangıcı duyuruldu" : "Promotion start announced",
    "promotion-end":tr ? "İndirim sonu duyuruldu" : "Promotion end announced"
  })[value];
  return <>
    {(busy || checking || waiting) && <Pending tr={tr} compact/>}
    {area === "security" && <><div className={c.block} onClickCapture={() => setOrigin("sessions")}>
    <h2>{tr ? "Oturumlar" : "Sessions"}</h2>
    {missing && <button disabled={busy} onClick={() => void run(() => list(1))}>{tr ? "Oturumları göster" : "List sessions"}</button>}
    {!sessions && !missing && <p className={c.hold}>{"\u00a0"}</p>}
    {sessions && <>
      {!sessions.items.length && <p>{tr ? "Etkin oturum bulunamadı." : "No active sessions."}</p>}
      {sessions.items.map((row, index) => <p key={index}>
        {row.current ? tr ? "Bu oturum" : "Current session" : tr ? "Diğer oturum" : "Other session"} <span className={c.when}>· {row.issuedAt ? <>{tr ? "Başlangıç" : "Started"} <LocalTime value={row.issuedAt} tr={tr}/></> :
          tr ? "Başlangıç bilinmiyor" : "Unknown start"}</span> <span className={c.when}>· {tr ? "Bitiş" : "Ends"} <LocalTime value={row.expiresAt} tr={tr}/></span>
      </p>)}
      {sessions.hasMore && <button disabled={busy} onClick={() => void run(() => list(page + 1))}>{tr ? "Sonraki oturumlar" : "Next sessions"}</button>}
    </>}
    <button disabled={busy} onClick={() => {
      if (window.confirm(tr ? "Tüm oturumlar ve bekleyen girişler kapatılsın mı?" : "Sign out everywhere and close pending sign-ins?")) void exit("all");
    }}>{tr ? "Tüm oturumları kapat" : "Sign out everywhere"}</button>
    {said("sessions")}
    </div>
    <div className={c.block} onClickCapture={() => setOrigin("factor")}>
    <h2>{tr ? "İki adımlı doğrulama" : "Two-step verification"}</h2>
    <p>{factor === undefined ? "\u00a0" : factor ? tr ? "Açık" : "On" : tr ? "Kapalı" : "Off"}</p>
    {/* An authenticator that is on cannot be set up a second time. */}
    {!factor && !spent && <button disabled={busy} onClick={() => void run(async () => {
      setCodes([]);
      setSecret("");
      setSecret(await api.setup());
    })}>{tr ? "Doğrulayıcı kur" : "Set up authenticator"}</button>}
    {secret && <>
      <p>{tr ? "Anahtarı doğrulayıcıya gir. Onaylayınca diğer oturumlar kapanır." : "Enter this key in your authenticator. Confirming signs out other sessions."}</p>
      <code data-enrollment="">{secret}</code>
      <button onClick={() => void copy(secret)}>{tr ? "Anahtarı kopyala" : "Copy key"}</button>
    </>}
    {secret && <form onSubmit={event => {
      event.preventDefault();
      const field = event.currentTarget.elements.namedItem("code") as HTMLInputElement;
      void run(async () => {
        let recovery: string[];
        try { recovery = await api.confirm(field.value); }
        catch (error) {
          const status = error instanceof AccountError ? error.status : 0;
          // A refused code leaves the setup open, and the next code is typed over the old one. A setup that
          // ran out of time refuses every code, so the notice also names a new setup.
          if (status === 422) {
            field.focus();
            field.select();
            return setNotice(tr ? "Kodu yeniden dene. Olmazsa kurulumu yeniden başlat." : "Try the code again. If it fails, start the setup again.");
          }
          // The service also refuses a setup after the sign-in grew older than five minutes. A reload would not help, so the page asks for a fresh sign-in.
          if (status === 409) return refused(403);
          if (status !== 429) throw error;
          // The count belongs to this session, and a new setup does not clear it. The setup closes and the way out takes its place.
          setSecret("");
          setSpent(true);
          return setNotice(tr ? "Çok deneme oldu. Çıkış yapıp yeniden giriş yap." : "Too many attempts. Sign out, then sign in again.");
        }
        setSecret("");
        setSessions(undefined);
        setCodes(recovery);
        setFactor(true);
        // Confirming signs out other sessions, so the list has changed.
        await list(1);
      });
    }}>
      <label>{tr ? "Kurulum kodu" : "Setup code"} <input name="code" required pattern="[0-9]{6}" autoComplete="one-time-code" /></label>
      <button disabled={busy}>{tr ? "Doğrulayıcıyı onayla" : "Confirm authenticator"}</button>
    </form>}
    {codes.length > 0 && <>
      <p>{tr ? "Kodları sakla. Yalnızca bir kez gösterilir." : "Keep these single-use codes safe. They appear only once."}</p>
      {codes.map((value, i) => <code key={i} data-recovery="">{value} </code>)}
      <button onClick={() => void copy(codes.join("\n"))}>{tr ? "Kodları kopyala" : "Copy codes"}</button>
      <button onClick={() => saveFile(new Blob([codes.join("\n") + "\n"], { type: "text/plain" }), "recovery-codes.txt")}>
        {tr ? "Kodları indir" : "Download codes"}</button>
      <button onClick={() => setCodes([])}>{tr ? "Kurtarma kodlarını gizle" : "Hide recovery codes"}</button>
    </>}
    {said("factor")}
    {spent && <button autoFocus disabled={busy} onClick={() => void exit("current")}>{tr ? "Çıkış yap" : "Sign out"}</button>}
    </div>
    <div className={c.block} onClickCapture={() => setOrigin("erase")}>
    <h2>{tr ? "Hesabı sil" : "Delete account"}</h2>
    <p>{tr ? "Hesabın ve şu veriler kalıcı olarak silinir:" : "Your account and this data are deleted for good:"}</p>
    <ul>{(tr ? ["Oturumlar","Koleksiyon","Takipler ve bildirimler","Yorumlar ve beğeniler","Araştırma ve asistan istekleri","Premium üyelik ve kalan süresi"] :
      ["Sessions","Collection","Watches and notifications","Comments and likes","Research and assistant requests","Premium membership and its remaining time"]
    ).map(item => <li key={item}>{item}</li>)}</ul>
    {erasing ? <>
      <p role="alert">{tr ? "Bu işlem geri alınamaz." : "This cannot be undone."}</p>
      <button data-final disabled={busy} onClick={() => void exit("erase")}>{tr ? "Kalıcı olarak sil" : "Delete for good"}</button>
      <button autoFocus disabled={busy} onClick={() => setErasing(false)}>{tr ? "Vazgeç" : "Cancel"}</button>
    </> : <button data-final autoFocus={erasing === false} disabled={busy} onClick={() => setErasing(true)}>{tr ? "Hesabı sil" : "Delete account"}</button>}
    {said("erase")}
    </div></>}
    {archive && <div className={c.block}>
    <p>{tr ? "Önceki isteklerini burada görür ve silersin." : "See and delete your earlier requests here."}</p>
    <button disabled={busy} onClick={() => void run(() => requests(true))}>{tr ? "İstek geçmişi" : "Past requests"}</button>
    {!!history?.items.length && <ul>{history.items.map(item => <li key={item.id}>
      <span>{(item.operation === "research" ? ["Araştırma","Research"] : ["Asistan","Assistant"])[tr ? 0 : 1]} · <LocalTime value={item.createdAt} tr={tr}/></span>
      <button disabled={busy} onClick={() => void run(() => erase(item.id))}>{tr ? "İsteği sil" : "Delete request"}</button></li>)}</ul>}
    {history?.more && <button disabled={busy} onClick={() => void run(() => requests(false))}>{tr ? "Sonraki istekler" : "Next requests"}</button>}
    {history && !history.items.length && <p>{tr ? "Geçmiş boş." : "No requests."}</p>}
    </div>}
    {premium && <>
      {!!ids.length && !watch && <div className={c.links+" "+s.row}>{ids.map(id => <ProductLink key={id} id={id} page={market} resolve/>)}</div>}
      {(watch || inbox) && <div className={c.block}>
      {missing && <button disabled={busy} onClick={() => void run(alerts)}>{
        watch ? tr ? "Takipleri getir" : "List watches" : tr ? "Bildirimleri getir" : "List notifications"}</button>}
      {watch && <>
      {!ids.length ? <><p>{tr ? "Takip için katalogdan bir model seç." : "Choose a model in the catalog to watch it."}</p>
        <div className={c.links+" "+s.row}><a href={browseUrl(market,{})}>{tr ? "Kataloğa git" : "Open catalog"}</a></div></> : <form {...refusals(tr, (name, why) =>
          name !== "maximum" || !why.stepMismatch ? undefined : tr ? "Fiyatı en çok iki ondalık haneyle yaz." : "Enter the price with at most two decimals.")}
        onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const field = (key: string) => String(form.get(key) ?? "").trim();
        const price = event.currentTarget.elements.namedItem("maximum");
        void run(async () => {
          try {
            await api.saveWatch({ variantId: field("variant"), topic: field("topic") as typeof watchTopics[number],
              maximum: field("maximum") ? Number(field("maximum")) : null,
              alternative: null, seller: null,
              destination: { market: field("market").toUpperCase(), shipTo: field("shipTo").toUpperCase(),
                currency: field("currency").toUpperCase() } });
          } catch (error) {
            if (!(error instanceof AccountError) || error.status !== 422) throw error;
            // The price is the only value typed here. A watch without one has nothing to correct.
            if (!(price instanceof HTMLInputElement)) return setNotice(tr ? "Bu takip kaydedilemedi." : "This watch could not be saved.");
            price.focus();
            return setNotice(tr ? "Fiyatı kontrol et." : "Check the price.");
          }
          await alerts();
        });
      }}>
        <input type="hidden" name="variant" value={ids[0]} />
        {/* The form says which model it is for. */}
        <p>{tr ? "Takip edilecek model" : "Model to watch"} · <ProductLink id={ids[0]} page={market} resolve/></p>
        {/* An alternative needs a second model. This form has only the chosen one. */}
        <label>{tr ? "Takip konusu" : "Watch topic"} <select name="topic" value={topic} onChange={event => setTopic(event.target.value as typeof topic)}>
          {watchTopics.filter(t => t !== "alternative").map(t => <option key={t} value={t}>{topicName(t)}</option>)}</select></label>
        {/* A price is typed with two decimals. The service takes four, and a watch saved with four keeps them.
            Zero and a price above the limit are refused before the request, with the words of a refused price. */}
        {topic === "price" && <label>{tr ? "Teslimat dahil en yüksek fiyat" : "Maximum delivered price"}{" · " + market.currency} <input name="maximum" type="number" min="0" step="0.01" inputMode="decimal" required /></label>}
        <input type="hidden" name="market" value={market.market} />
        <input type="hidden" name="shipTo" value={market.shipTo} />
        <input type="hidden" name="currency" value={market.currency} />
        <button disabled={busy}>{tr ? "Takibi kaydet" : "Save watch"}</button>
      </form>}
      {watches && !watches.length && <p>{tr ? "Henüz takip yok." : "No watches yet."}</p>}
      {!!watches?.length && <ul>{watches.map(row => <li key={row.id}>
        <span><ProductLink id={row.variantId} page={market} target={row.destination} resolve/> · {row.paused ? tr ? "Duraklatıldı" : "Paused" : tr ? "Etkin" : "Active"} · {topicName(row.topic)}{row.maximum != null && <> · {tr ? "Hedef" : "Target"} {money(row.maximum, row.destination.currency, tr)}</>} · {row.destination.market} / {row.destination.shipTo} · {row.destination.currency}</span>
        {/* Saving a paused watch again resumes it, with its own topic, price and destination. */}
        {row.paused && <button disabled={busy} onClick={() => void run(async () => {
          const { id, paused, ...watch } = row;
          await api.saveWatch(watch);
          await alerts();
        })}>{tr ? "Devam ettir" : "Resume"}</button>}
        <button disabled={busy} onClick={() => void run(async () => {
          await api.removeWatch(row.id);
          await alerts();
        })}>{tr ? "Takibi kaldır" : "Remove watch"}</button></li>)}</ul>}
      </>}
      {inbox && <>
      {notes && !notes.length && <p>{tr ? "Yeni bildirim yok." : "No notifications."}</p>}
      {!!notes?.length && <ul>{notes.map(row => <li key={row.id}>
        <span><ProductLink id={row.variantId} page={market} target={row.destination} resolve/> · {happened(row.topic)} · <LocalTime value={row.occurredAt} tr={tr}/>
        <Sale {...row.details} tr={tr} currency={row.destination.currency} />
        {row.alternative && <>{" "}<ProductLink id={row.alternative} page={market} target={row.destination} resolve/>
          <Sale tr={tr} currency={row.destination.currency} source={row.details.alternativeSource}
            condition={row.details.alternativeCondition} total={row.details.alternativeTotal} url={row.details.alternativeUrl} />
        </>}</span>
        {!row.read && <button disabled={busy} onClick={() => void run(async () => {
          await api.markRead(row.id);
          await alerts();
        })}>{tr ? "Okundu işaretle" : "Mark read"}</button>}</li>)}</ul>}
      </>}
      </div>}
      {archive && <div className={c.block}>
      <h2>{tr ? "Araştırma raporları" : "Research reports"}</h2>
      {missing && <button disabled={busy} onClick={() => void run(() => loadLibrary())}>{tr ? "Araştırma kütüphanesi" : "Research library"}</button>}
      {library && !library.items.length && <p>{tr ? "Kütüphane boş." : "No reports yet."}</p>}
      {/* The service sends no allowance while new jobs are closed. That is a state and no failed read, so nothing is offered to try again. */}
      {library && !library.allowance && <p>{tr ? "Yeni araştırma şu an kapalı." : "New research is closed right now."}</p>}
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
        <p>{tr ? "İstek durumu" : "Request status"} · {jobLabels[job.state][tr ? 0 : 1]}</p>
        <p>{tr ? "Ücret durumu" : "Cost status"} · {costLabels[job.cost.state][tr ? 0 : 1]}</p>
        <p>{tr ? "Kullanılan / üst sınır" : "Spent / ceiling"} · {job.cost.spentMicros == null ? "?" : amount(job.cost.spentMicros,tr)} / {amount(job.cost.ceilingMicros,tr)}</p>
        {job.state === "Completed" && <p role="status">{job.report ?
          (tr ? "Kaydedilen rapor" : "Saved report") : job.reassessment ?
          (tr ? "Güncel kaynaklar" : "Current evidence") : evidenceMissing ?
          (tr ? "Güncel kaynaklara ulaşılamıyor." : "Current evidence unavailable.") :
          (tr ? "Güncel veri yok." : "No current evidence.")}</p>}
        {job.report?.choices.map(c => <p key={c.variantId}><ProductLink id={c.variantId} page={market} target={c.offer?.destination} resolve/> · {reasonLabels[c.reason][tr ? 0 : 1]}
          {c.offer && <Sale {...c.offer} tr={tr} currency={c.offer.destination.currency} />}</p>)}
        {job.report?.gaps.map((gap, i) => <p key={i}>{tr ? "Eksik" : "Missing"} · {gapLabels[gap][tr ? 0 : 1]}</p>)}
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
    <p role="status">{area === "security" && origin ? "" : notice}</p>
  </>;
}
