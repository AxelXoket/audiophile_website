import { useEffect, useRef, useState } from "react";
import type { actions } from "./actions";
import { browseUrl, label, money } from "./catalogDesign";
import { passFocus, Pending, refusals, retryIn, Send, type useBusy } from "./Pending";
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
type Place = "page" | "sessions" | "factor" | "erase";
/** Whether a request still runs. */
const unfinished = (state?: keyof typeof jobLabels) => state === "Queued" || state === "Running";

export function AccountTools({ api, busy, premium, target, onUnread, reading, refused, away }: {
  away: boolean;
  busy: ReturnType<typeof useBusy>;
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
  // `later` marks a page after the first one. Once it is empty, the pages before it still hold something.
  const [history, setHistory] = useState<Result<"history"> & { later: boolean }>();
  const [secret, setSecret] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  // After too many wrong setup codes this session can confirm no authenticator. Only a new sign-in can.
  const [spent, setSpent] = useState(false);
  // Whether two-step sign-in is on. Unknown until the server answers.
  const [factor, setFactor] = useState<boolean>();
  const [watches, setWatches] = useState<Result<"watches">>();
  // What was changed here since the lists were read. It lies over them, so an answer that was on its way meanwhile brings nothing old back.
  const [saved, setSaved] = useState<Result<"watches">>([]);
  const [gone, setGone] = useState<string[]>([]);
  const [opened, setOpened] = useState<string[]>([]);
  const still = <T extends { id: string }>(rows: T[] = []) => rows.filter(row => !gone.includes(row.id));
  const [notes, setNotes] = useState<Result<"notifications">>();
  const news = notes?.map(row => opened.includes(row.id) ? { ...row, read:true } : row);
  const [checking, setChecking] = useState(false);
  const [library, setLibrary] = useState<Result<"library"> & { later: boolean }>();
  const [job, setJob] = useState<Result<"job">>();
  // What a press came to. The security page says it in the block of that press, every other page at its end.
  const [notices, setNotices] = useState<Partial<Record<Place,string>>>({});
  const say = (text: string, at: Place = "page") => setNotices(all => ({ ...all, [at]:text }));
  const [topic, setTopic] = useState<typeof watchTopics[number]>("price");
  // A section opens with its own list. Its button appears only while no read has brought that list.
  const [missing, setMissing] = useState(false);
  // Unset until the confirmation has been opened once. After a cancel the first button takes the focus back.
  const [erasing, setErasing] = useState<boolean>();
  const said = (at: Place) => <p role="status">{notices[at]}</p>;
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
    if (premium && previous && previous.tag === api.scopeTag) void run("request " + previous.id,"read",() => show(previous.id));
    return () => {
      selected.current?.close?.();
      if (selected.current) api.stop(selected.current.id);
      selected.current = null;
      setJob(undefined);
    };
  }, [api,premium,reading]);

  function failed(error: unknown, at?: Place) {
    if (api.signal.aborted) return;
    // The page itself says what a refusal for an old sign-in asks for.
    if (error instanceof AccountError && error.status === 403) return refused(403);
    if (error instanceof AccountError) {
      if (error.status === 429 && error.retryAfter) return say(retryIn(error.retryAfter, tr), at);
      if (error.status === 409) return say(tr ? "Devam etmek için sayfayı yenile." : "Reload the page to continue.", at);
      if (error.status === 404) return say(tr ? "Bu kayda ulaşılamıyor." : "This record is unavailable.", at);
      if (error.status === 422) return say(tr ? "Girilen değerleri kontrol et." : "Check the submitted values.", at);
    }
    say(tr ? "İstek tamamlanamadı. Yeniden dene." : "Request failed. Try again.", at);
  }

  // A session that the server already closed cannot close the others or delete the account.
  const exit = (own: string, mode: "current" | "all" | "erase", at: Place) => run("exit",own,async () => {
    try { await api.leave(mode); }
    catch (error) {
      if (error instanceof AccountError && error.status === 401) refused(401);
      throw error;
    }
  },at);

  // The browser may refuse the clipboard. The text stays on the page to select by hand.
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      say(tr ? "Kopyalandı." : "Copied.","factor");
    } catch { say(tr ? "Kopyalanamadı. Elle seç." : "Could not copy. Select it by hand.","factor"); }
  }

  const run = (thing: string, own: string, action: () => Promise<void>, at?: Place) => busy.hold(thing, own, async () => {
    if (api.signal.aborted) return;
    say("", at);
    try { await action(); }
    catch (error) { failed(error, at); }
  });

  // The rows on the page stay until the next ones are there. An answer shows unless a newer one already does, so a read that fails takes
  // nothing from an older one that is still on its way.
  const asks = useRef(new Map<string, { asked: number; shown: number }>());
  function latest(thing: string) {
    const count = asks.current.get(thing) ?? { asked:0, shown:0 }, turn = ++count.asked;
    asks.current.set(thing, count);
    return {
      shows: () => {
        if (api.signal.aborted || turn < count.shown) return false;
        count.shown = turn;
        return true;
      },
      last: () => !api.signal.aborted && turn === count.asked
    };
  }
  /** Reads a list that has a button of its own while no read has brought it. Nothing comes back when another read was asked for meanwhile. */
  async function listed<T>(thing: string, read: () => Promise<T>) {
    const own = latest(thing);
    try {
      const rows = await read();
      if (!own.shows()) return;
      setMissing(false);
      return rows;
    } catch (error) {
      if (!own.last()) return;
      setMissing(true);
      throw error;
    }
  }
  async function list(page: number) {
    const next = await listed("sessions",() => api.sessions(page));
    if (!next) return;
    setSessions(next);
    setPage(page);
  }
  async function twoStep() {
    const own = latest("factor"), on = await api.twoStep();
    if (own.shows()) setFactor(on);
  }

  // The next page of these two starts after the last request of the one before it. Once that request is deleted, the list starts over.
  const over = (error: unknown) => error instanceof AccountError && (error.status === 409 || error.status === 404);
  async function requests(restart: boolean) {
    try { setHistory({ ...await api.history(restart), later:!restart }); }
    catch (error) {
      if (restart || !over(error)) throw error;
      await requests(true);
    }
  }
  // The balance comes with every page of the reports. A page that was asked for earlier brings no older balance back.
  const balance = useRef<Result<"library">["allowance"]>(null);
  async function reports(before?: string) {
    const own = latest("balance"), next = await api.library(before);
    if (own.shows()) balance.current = next.allowance;
    return { ...next, allowance:balance.current };
  }
  async function loadLibrary(before?: string) {
    try {
      const next = await listed("library",() => reports(before));
      if (next) setLibrary({ ...next, later:!!before });
    }
    catch (error) {
      if (!before || !over(error)) throw error;
      await loadLibrary();
    }
  }

  // A row goes once the server has let go of it. What another tab took away already is gone as well.
  const drop = (button: HTMLElement, thing: string, own: string, id: string, ask: () => Promise<void>, then?: () => Promise<void> | void) => void run(thing, own, async () => {
    try { await ask(); }
    catch (error) {
      if (!(error instanceof AccountError && error.status === 404)) throw error;
    }
    passFocus(button);
    setGone(ids => [...ids,id]);
    await then?.();
  });

  function erase(button: HTMLElement, id: string) {
    if (!window.confirm(tr ? "İstek silinsin mi? Mevcut ücretler geçerli kalır." : "Delete this request? Existing charges still count.")) return;
    drop(button,"request " + id,"erase",id,() => api.eraseHistory(id),async () => {
      if (selected.current?.id === id) clearJob();
      // A request that still ran has given its slot back.
      if (!shelf.current?.allowance) return;
      const after = await reports().catch(() => undefined);
      if (after) setLibrary(shown => shown && { ...shown, allowance:after.allowance });
    });
  }
  const shelf = useRef(library);
  shelf.current = library;

  // Each section reads only its own list, so the other one cannot take it away.
  async function watched() {
    const before = saved, rows = await listed("watches",api.watches);
    if (!rows) return;
    setWatches(rows);
    setSaved(rows => rows.filter(row => !before.includes(row)));
  }
  // The notifications bring the list of their own section and, beside every other one, only the number of the unread.
  async function notified() {
    if (inbox) {
      const rows = await listed("notifications",api.notifications);
      if (rows) setNotes(rows);
      return;
    }
    const own = latest("notifications"), rows = await api.notifications();
    if (own.shows()) onUnread(rows.filter(n => !n.read).length);
  }
  const alerts = () => watch ? watched() : notified();
  useEffect(() => { if (news) onUnread(news.filter(n => !n.read).length); }, [notes, opened, onUnread]);
  // The reader is back in the tab and the page in sight. What may have changed meanwhile is read behind it. Without an answer it stays as it is.
  // A list whose button still waits is left to that. A first read that still runs asked before the reader left, so the newer answer stands.
  const left = useRef(false);
  useEffect(() => {
    const back = left.current && !away;
    left.current = away;
    if (!back) return;
    const quietly = (read: Promise<void>) => void read.catch(() => undefined);
    if (area === "security") {
      if (page === 1 && !busy.runs("sessions")) quietly(list(1));
      quietly(twoStep());
    }
    if (!premium) return;
    quietly(notified());
    if (watch && !busy.runs("list")) quietly(watched());
    // What became of a request that ran may not have come through.
    if (job && waiting) quietly(show(job.id,true));
    if (archive && (library ? !library.later : !missing) && !busy.runs("library")) quietly(loadLibrary());
  }, [away]);

  // An equal watch is the same one, and saving it again resumes it.
  async function keep(watch: Parameters<typeof api.saveWatch>[0]) {
    const id = await api.saveWatch(watch);
    setSaved(rows => [...rows.filter(row => row.id !== id), { ...watch, id, paused:false }]);
    // The watch is saved, whatever becomes of the list. Without a list its button stands there.
    if (!watches) await watched().catch(() => undefined);
  }
  // The server lists watches by their number.
  const watching = watches && still([...watches.filter(row => !saved.some(one => one.id === row.id)), ...saved]).sort((a,b) => a.id < b.id ? -1 : 1);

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
    }, undefined, true);
  }

  // A request that is read `again` keeps its place and its events until its new state is there.
  async function show(id: string, again = false) {
    if (!again) { clearJob(); selected.current = { id }; }
    const own = latest("request"), here = () => selected.current?.id === id, started = performance.now();
    const first = await api.readJob(id).catch(error => { if (here() && own.last()) throw error; });
    // Another request was opened meanwhile. What became of this one is no news any more.
    if (!first || !here() || !own.shows()) return;
    selected.current?.close?.();
    api.stop(id);
    const subscription = { id };
    selected.current = subscription;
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
    if (area !== "security") return;
    void run("sessions","read",() => list(1),"sessions");
    // Without an answer the heading stands alone, and the setup stays in reach.
    void run("factor","read",() => twoStep().catch(() => undefined),"factor");
  }, [api, area]);

  useEffect(() => {
    if (!premium) return;
    let own = true;
    setChecking(true);
    void notified().catch(error => { if (inbox) failed(error); }).finally(() => { if (own) setChecking(false); });
    // An open report comes back first after a return to this tab.
    if (archive && reading.current) setMissing(true);
    else if (archive) void run("library","read",() => loadLibrary());
    if (watch) void run("list","read",alerts);
    return () => { own = false; latest("notifications").shows(); setChecking(false); };
  }, [api, premium, inbox, watch, archive, onUnread]);

  const waiting = unfinished(job?.state);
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
    {(busy.reading || checking || waiting) && <Pending tr={tr} compact/>}
    {area === "security" && <><div className={c.block}>
    <h2>{tr ? "Oturumlar" : "Sessions"}</h2>
    {missing && !sessions && <Send {...busy.send("sessions","list")} onClick={() => void run("sessions","list",() => list(1),"sessions")}>{tr ? "Oturumları göster" : "List sessions"}</Send>}
    {!sessions && !missing && <p className={c.hold}>{"\u00a0"}</p>}
    {sessions && <>
      {!sessions.items.length && <p>{tr ? "Etkin oturum bulunamadı." : "No active sessions."}</p>}
      {sessions.items.map((row, index) => <p key={index}>
        {row.current ? tr ? "Bu oturum" : "Current session" : tr ? "Diğer oturum" : "Other session"} <span className={c.when}>· {row.issuedAt ? <>{tr ? "Başlangıç" : "Started"} <LocalTime value={row.issuedAt} tr={tr}/></> :
          tr ? "Başlangıç bilinmiyor" : "Unknown start"}</span> <span className={c.when}>· {tr ? "Bitiş" : "Ends"} <LocalTime value={row.expiresAt} tr={tr}/></span>
      </p>)}
      {sessions.hasMore && <Send {...busy.send("sessions","next")} onClick={() => void run("sessions","next",() => list(page + 1),"sessions")}>{tr ? "Sonraki oturumlar" : "Next sessions"}</Send>}
    </>}
    <Send {...busy.send("exit","all")} onClick={() => {
      if (window.confirm(tr ? "Tüm oturumlar ve bekleyen girişler kapatılsın mı?" : "Sign out everywhere and close pending sign-ins?")) void exit("all","all","sessions");
    }}>{tr ? "Tüm oturumları kapat" : "Sign out everywhere"}</Send>
    {said("sessions")}
    </div>
    <div className={c.block}>
    <h2>{tr ? "İki adımlı doğrulama" : "Two-step verification"}</h2>
    <p>{factor === undefined ? "\u00a0" : factor ? tr ? "Açık" : "On" : tr ? "Kapalı" : "Off"}</p>
    {/* An authenticator that is on cannot be set up a second time. */}
    {!factor && !spent && <Send {...busy.send("factor","setup")} onClick={() => void run("factor","setup",async () => {
      // The key stays until the next one comes. A setup that fails takes it away, because no code of it is accepted any more.
      setSecret(await api.setup().catch(error => { setSecret(""); throw error; }));
    },"factor")}>{tr ? "Doğrulayıcı kur" : "Set up authenticator"}</Send>}
    {secret && <>
      <p>{tr ? "Anahtarı doğrulayıcıya gir. Onaylayınca diğer oturumlar kapanır." : "Enter this key in your authenticator. Confirming signs out other sessions."}</p>
      <code data-enrollment="">{secret}</code>
      <button onClick={() => void copy(secret)}>{tr ? "Anahtarı kopyala" : "Copy key"}</button>
    </>}
    {secret && <form key={secret} onSubmit={event => {
      event.preventDefault();
      const field = event.currentTarget.elements.namedItem("code") as HTMLInputElement;
      void run("factor","confirm",async () => {
        let recovery: string[];
        try { recovery = await api.confirm(field.value); }
        catch (error) {
          const status = error instanceof AccountError ? error.status : 0;
          // A refused code leaves the setup open, and the next code is typed over the old one. A setup that
          // ran out of time refuses every code, so the notice also names a new setup.
          if (status === 422) {
            field.focus();
            field.select();
            return say(tr ? "Kodu yeniden dene. Olmazsa kurulumu yeniden başlat." : "Try the code again. If it fails, start the setup again.","factor");
          }
          // The service also refuses a setup after the sign-in grew older than five minutes. A reload would not help, so the page asks for a fresh sign-in.
          if (status === 409) return refused(403);
          if (status !== 429) throw error;
          // The count belongs to this session, and a new setup does not clear it. The setup closes and the way out takes its place.
          setSecret("");
          setSpent(true);
          return say(tr ? "Çok deneme oldu. Çıkış yapıp yeniden giriş yap." : "Too many attempts. Sign out, then sign in again.","factor");
        }
        setSecret("");
        setCodes(recovery);
        latest("factor").shows();
        latest("sessions").shows();
        setFactor(true);
        // Confirming signs out other sessions, so the list has changed. Without the new one the old one goes as well.
        void list(1).catch(error => { setSessions(undefined); failed(error,"sessions"); });
      },"factor");
    }}>
      <label>{tr ? "Kurulum kodu" : "Setup code"} <input name="code" required pattern="[0-9]{6}" autoComplete="one-time-code" /></label>
      <Send {...busy.send("factor","confirm")}>{tr ? "Doğrulayıcıyı onayla" : "Confirm authenticator"}</Send>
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
    {spent && <Send {...busy.send("exit","spent")} autoFocus onClick={() => void exit("spent","current","factor")}>{tr ? "Çıkış yap" : "Sign out"}</Send>}
    </div>
    <div className={c.block}>
    <h2>{tr ? "Hesabı sil" : "Delete account"}</h2>
    <p>{tr ? "Hesabın ve şu veriler kalıcı olarak silinir:" : "Your account and this data are deleted for good:"}</p>
    <ul>{(tr ? ["Oturumlar","Koleksiyon","Takipler ve bildirimler","Yorumlar ve beğeniler","Araştırma ve asistan istekleri","Premium üyelik ve kalan süresi"] :
      ["Sessions","Collection","Watches and notifications","Comments and likes","Research and assistant requests","Premium membership and its remaining time"]
    ).map(item => <li key={item}>{item}</li>)}</ul>
    {erasing ? <>
      <p role="alert">{tr ? "Bu işlem geri alınamaz." : "This cannot be undone."}</p>
      <Send {...busy.send("exit","erase")} data-final onClick={() => void exit("erase","erase","erase")}>{tr ? "Kalıcı olarak sil" : "Delete for good"}</Send>
      <button autoFocus disabled={busy.leaving} onClick={() => setErasing(false)}>{tr ? "Vazgeç" : "Cancel"}</button>
    </> : <button data-final autoFocus={erasing === false} disabled={busy.leaving} onClick={() => setErasing(true)}>{tr ? "Hesabı sil" : "Delete account"}</button>}
    {said("erase")}
    </div></>}
    {archive && <div className={c.block}>
    <p>{tr ? "Önceki isteklerini burada görür ve silersin." : "See and delete your earlier requests here."}</p>
    <Send {...busy.send("requests","list")} onClick={() => void run("requests","list",() => requests(true))}>{tr ? "İstek geçmişi" : "Past requests"}</Send>
    {!!still(history?.items).length && <ul>{still(history?.items).map(item => <li key={item.id}>
      <span>{(item.operation === "research" ? ["Araştırma","Research"] : ["Asistan","Assistant"])[tr ? 0 : 1]} · <LocalTime value={item.createdAt} tr={tr}/></span>
      <Send {...busy.send("request " + item.id,"erase")} onClick={event => erase(event.currentTarget, item.id)}>{tr ? "İsteği sil" : "Delete request"}</Send></li>)}</ul>}
    {history?.more && <Send {...busy.send("requests","next")} onClick={() => void run("requests","next",() => requests(false))}>{tr ? "Sonraki istekler" : "Next requests"}</Send>}
    {history && !still(history.items).length && !history.more && !history.later && <p>{tr ? "Geçmiş boş." : "No requests."}</p>}
    </div>}
    {premium && <>
      {!!ids.length && !watch && <div className={c.links+" "+s.row}>{ids.map(id => <ProductLink key={id} id={id} page={market} resolve/>)}</div>}
      {(watch || inbox) && <div className={c.block}>
      {missing && !(watch ? watches : notes) && <Send {...busy.send("list","list")} onClick={() => void run("list","list",alerts)}>{
        watch ? tr ? "Takipleri getir" : "List watches" : tr ? "Bildirimleri getir" : "List notifications"}</Send>}
      {watch && <>
      {!ids.length ? <><p>{tr ? "Takip için katalogdan bir model seç." : "Choose a model in the catalog to watch it."}</p>
        <div className={c.links+" "+s.row}><a href={browseUrl(market,{})}>{tr ? "Kataloğa git" : "Open catalog"}</a></div></> : <form {...refusals(tr, (name, why) =>
          name !== "maximum" || !why.stepMismatch ? undefined : tr ? "Fiyatı en çok iki ondalık haneyle yaz." : "Enter the price with at most two decimals.")}
        onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const field = (key: string) => String(form.get(key) ?? "").trim();
        const price = event.currentTarget.elements.namedItem("maximum");
        void run("new watch","save",async () => {
          try {
            await keep({ variantId: field("variant"), topic: field("topic") as typeof watchTopics[number],
              maximum: field("maximum") ? Number(field("maximum")) : null,
              alternative: null, seller: null,
              destination: { market: field("market").toUpperCase(), shipTo: field("shipTo").toUpperCase(),
                currency: field("currency").toUpperCase() } });
          } catch (error) {
            if (!(error instanceof AccountError) || error.status !== 422) throw error;
            // The price is the only value typed here. A watch without one has nothing to correct.
            if (!(price instanceof HTMLInputElement)) return say(tr ? "Bu takip kaydedilemedi." : "This watch could not be saved.");
            price.focus();
            say(tr ? "Fiyatı kontrol et." : "Check the price.");
          }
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
        <Send {...busy.send("new watch","save")}>{tr ? "Takibi kaydet" : "Save watch"}</Send>
      </form>}
      {watching && !watching.length && <p>{tr ? "Henüz takip yok." : "No watches yet."}</p>}
      {!!watching?.length && <ul>{watching.map(row => <li key={row.id}>
        <span><ProductLink id={row.variantId} page={market} target={row.destination} resolve/> · {row.paused ? tr ? "Duraklatıldı" : "Paused" : tr ? "Etkin" : "Active"} · {topicName(row.topic)}{row.maximum != null && <> · {tr ? "Hedef" : "Target"} {money(row.maximum, row.destination.currency, tr)}</>} · {row.destination.market} / {row.destination.shipTo} · {row.destination.currency}</span>
        {/* Saving a paused watch again resumes it, with its own topic, price and destination. */}
        {row.paused && <Send {...busy.send("watch " + row.id,"resume")} onClick={event => {
          const { id, paused, ...watch } = row, button = event.currentTarget;
          void run("watch " + id,"resume",async () => { await keep(watch); passFocus(button,true); });
        }}>{tr ? "Devam ettir" : "Resume"}</Send>}
        <Send {...busy.send("watch " + row.id,"remove")} onClick={event =>
          drop(event.currentTarget,"watch " + row.id,"remove",row.id,() => api.removeWatch(row.id))}>{tr ? "Takibi kaldır" : "Remove watch"}</Send></li>)}</ul>}
      </>}
      {inbox && <>
      {news && !news.length && <p>{tr ? "Yeni bildirim yok." : "No notifications."}</p>}
      {!!news?.length && <ul>{news.map(row => <li key={row.id}>
        <span><ProductLink id={row.variantId} page={market} target={row.destination} resolve/> · {happened(row.topic)} · <LocalTime value={row.occurredAt} tr={tr}/>
        <Sale {...row.details} tr={tr} currency={row.destination.currency} />
        {row.alternative && <>{" "}<ProductLink id={row.alternative} page={market} target={row.destination} resolve/>
          <Sale tr={tr} currency={row.destination.currency} source={row.details.alternativeSource}
            condition={row.details.alternativeCondition} total={row.details.alternativeTotal} url={row.details.alternativeUrl} />
        </>}</span>
        {!row.read && <Send {...busy.send("notification " + row.id,"read it")} onClick={event => {
          const button = event.currentTarget;
          void run("notification " + row.id,"read it",async () => {
            await api.markRead(row.id);
            passFocus(button,true);
            setOpened(ids => [...ids,row.id]);
          });
        }}>{tr ? "Okundu işaretle" : "Mark read"}</Send>}</li>)}</ul>}
      </>}
      </div>}
      {archive && <div className={c.block}>
      <h2>{tr ? "Araştırma raporları" : "Research reports"}</h2>
      {(library ? library.later && !still(library.items).length && !library.next : missing) && <Send {...busy.send("library","list")} onClick={() => void run("library","list",() => loadLibrary())}>{tr ? "Araştırma kütüphanesi" : "Research library"}</Send>}
      {library && !still(library.items).length && !library.next && !library.later && <p>{tr ? "Kütüphane boş." : "No reports yet."}</p>}
      {/* The service sends no allowance while new jobs are closed. That is a state and no failed read, so nothing is offered to try again. */}
      {library && !library.allowance && <p>{tr ? "Yeni araştırma şu an kapalı." : "New research is closed right now."}</p>}
      {still(library?.items).map(item => <p className={c.entry} key={item.id}>
        <LocalTime value={item.createdAt} tr={tr}/>
        {jobLabels[item.state][tr ? 0 : 1]}
        <Send {...busy.send("request " + item.id,"open")} onClick={() => void run("request " + item.id,"open",() => show(item.id))}>{tr ? "Araştırmayı aç" : "Read research"}</Send></p>)}
      {library?.next && <Send {...busy.send("library","next")} onClick={() => void run("library","next",() => loadLibrary(library.next!))}>
        {tr ? "Sonraki araştırmalar" : "Next research page"}</Send>}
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
        {waiting &&
          <Send {...busy.send("request " + job.id,"cancel")} onClick={() => {
            if (window.confirm(tr ? "İstek iptal edilsin mi? Mevcut ücretler geçerli kalır." : "Cancel this request? Existing charges still count."))
              void run("request " + job.id,"cancel",async () => {
                await api.cancel(job.id);
                if (selected.current?.id === job.id) await show(job.id,true);
              });
          }}>{tr ? "İsteği iptal et" : "Cancel request"}</Send>}
      </>}
      </div>}
    </>}
    {said("page")}
  </>;
}
