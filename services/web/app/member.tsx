import { LocalTime } from "./Reading";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { Masthead } from "./CatalogViews";
import { ProductLink } from "./Reading";
import { browseUrl } from "./catalogDesign";
import { entryTarget, entryUrl, googleSelection, rememberGoogle, sections, workspace, workspaceUrl, type Area, type Entry } from "./journey";
import s from "./atelier.module.css";
import c from "./studio.module.css";
import m from "./motion.module.css";
import { usePlayback } from "./Starlight";
import entry from "./starlight.module.css";
import { usedChallenge } from "./challenge";
import { SignIn } from "./sign-in";
import { actions } from "./actions";
import { Pending } from "./Pending";
import { Driver, Guest, Plans, Preview } from "./Studio";
import { Icon } from "./Icons";
import { AccountTools } from "./tools";
import { createAccount, AccountError, premiumVisible, type Panel, type Section } from "./account";

const periodLabels = {
  active: ["Etkin", "Active"], paid: ["Ödendi", "Paid"],
  ending: ["Dönem sonunda bitecek", "Ends after this period"],
  past_due: ["Ödeme gecikti", "Payment overdue"], expired: ["Sona erdi", "Expired"],
  revoked: ["Erişim kaldırıldı", "Access revoked"], pending: ["Beklemede", "Pending"]
} as const;

export default function Member() {
  const path = useLocation().pathname;
  const mode: Entry | undefined = path.endsWith("/login") ? "login" : path.endsWith("/register") ? "register" : undefined;
  const [target, setTarget] = useState(() => workspace(path,""));
  const [unread, setUnread] = useState<number | null>(null);
  const [offset, move] = useState(0);
  const [view, setView] = useState<Panel>({ kind: "loading" });
  // Rechecking identity discards the form. The motion choice lasts until this page closes.
  const playback = usePlayback();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [generation, advance] = useState(0);
  const active = useRef<ReturnType<typeof createAccount> | null>(null);
  const reading = useRef<{id:string; tag:string} | null>(null);
  const [tools, setTools] = useState<ReturnType<typeof actions> | null>(null);

  useEffect(() => {
    reading.current = null;
    if (mode === "login" && location.hash === "#registered") {
      const destination = googleSelection("consume",location);
      const selected = destination && new URL(destination,location.origin);
      const next = selected ? workspace(selected.pathname,selected.hash) : workspace(path,"");
      history.replaceState({ ...history.state, registered:true }, "", entryUrl("login",next));
    }
    const selection = () => mode ? entryTarget(path,location.hash) : workspace(path,location.hash);
    setTarget(selection());
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("account-change");
    const reset = () => {
      active.current?.clear();
      active.current = null;
      setUnread(null);
      move(0);
      setNotice("");
      setBusy(false);
      if (document.visibilityState === "hidden") return;
      if (usedChallenge()) return window.location.reload();
      const current = createAccount(fetch, state => {
        if (active.current !== current) return;
        setUnread(null);
        advance(n => n + 1);
        if (state.kind === "signed-out") {
          reading.current = null;
        }
        if (state.kind === "member") {
          rememberGoogle("clear");
          if (path === "/account" && !location.search && location.hash === "#signed-in") {
            const destination = googleSelection("consume",location);
            history.replaceState(history.state, "", "/account");
            channel?.postMessage("refresh");
            if (destination) {
              location.replace(destination);
              return;
            }
          }
          if (state.collection) move(n => n < state.collection!.length ? n : 0);
          const session = current.session();
          const premium = premiumVisible(state, Date.now());
          if (!premium || reading.current?.tag !== session.scopeTag) reading.current = null;
          setTools(actions(session));
        } else setTools(null);
        setView(state);
      });
      active.current = current;
      void current.refresh();
    };
    const leave = () => {
      active.current?.clear();
      active.current = null;
      setUnread(null);
      move(0);
      setNotice("");
      setBusy(false);
    };
    const resume = (event: PageTransitionEvent) => { if (event.persisted) reset(); };
    const select = () => {
      reading.current = null;
      setTarget(selection());
      reset();
    };
    if (channel) channel.onmessage = () => {
      rememberGoogle("clear");
      reset();
    };
    window.addEventListener("hashchange", select);
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", resume);
    reset();
    return () => {
      channel?.close();
      window.removeEventListener("hashchange", select);
      document.removeEventListener("visibilitychange", reset);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", resume);
      const current = active.current;
      active.current = null;
      current?.clear();
    };
  }, [path]);

  useEffect(() => {
    const end = view.kind === "member" && view.period?.paidUntil;
    if (!end) return;
    const remaining = Date.parse(end) - Date.now();
    if (!(remaining > 0)) return;
    const timer = setTimeout(() => void active.current?.refresh(true), Math.min(remaining, 2147483647));
    return () => clearTimeout(timer);
  }, [view]);

  async function run(action: (controller: NonNullable<typeof active.current>) => Promise<unknown>) {
    const current = active.current;
    if (!current || busy) return;
    setNotice("");
    setBusy(true);
    try {
      if (await action(current) === false && current === active.current)
        setNotice(tr ? "Değişiklik kaydedilemedi. Yeniden dene." : "Could not save. Try again.");
    } catch (error) {
      if (current !== active.current) return;
      setNotice(error instanceof AccountError && error.status === 409 ? tr ? "Bu bölümü baştan indir." : "Restart this export section." :
        error instanceof AccountError && error.status === 403 ? tr ? "Yeniden giriş yap." : "Sign in again." :
        tr ? "İstek tamamlanamadı." : "Request failed.");
    } finally {
      if (current === active.current) setBusy(false);
    }
  }

  function download(section: Section) {
    return run(async current => {
      const { file, more } = await current.exportPage(section);
      if (current !== active.current) return;
      const link = document.createElement("a");
      const url = URL.createObjectURL(file);
      link.href = url;
      link.download = section + ".json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (more) setNotice(tr ? "Sonraki sayfayı indir." : "Download the next page.");
    });
  }

  const { area, page } = target;
  const tr = page.lang === "tr";
  const title = sections[area][tr ? 0 : 1];
  const catalog = browseUrl(page, {});
  const dashboard = path === "/account";
  const premium = view.kind === "member" && premiumVisible(view, Date.now());
  const restricted = area === "watches" || area === "notifications";
  const preview = area === "research" || area === "assistant";
  const shown = (...names: Area[]) => dashboard || names.includes(area);
  const period = view.kind === "member" && view.period;

  const level = period ? premium ? "Premium" : tr ? "Ücretsiz" : "Free" : tr ? "Üyelik alınamadı" : "Membership unavailable";
  const access = mode || dashboard || area === "account";
  const guest = view.kind === "signed-out";
  const opposite = { ...page, lang:tr ? "en" as const : "tr" as const };
  const language = mode ? entryUrl(mode,{ ...target,page:opposite }) : workspaceUrl(area,opposite,target.ids);
  const identity = view.kind === "member" ? tr ? "Oturum açık" : "Signed in" :
    guest ? tr ? "Oturum kapalı" : "Signed out" :
      view.kind === "unavailable" ? tr ? "Hesaba ulaşılamadı" : "Account unavailable" : "";
  const signIn = access && guest;
  const heading = mode ? mode === "login" ? tr ? "Giriş yap" : "Sign in" : tr ? "Hesap oluştur" : "Create account" : title;
  const loginPage = mode && view.kind !== "member";
  const ready = !signIn && !loginPage && !busy && (guest || view.kind === "member");
  const sky = mode && signIn;
  return <div className={sky ? s.site + " " + entry.cosmos : ready ? s.site + " " + m.ready : s.site}>
    <Masthead tr={tr} showCollection={false}/>
    <div className={s.wrap + " " + c.utility}>
      <a className={m.backLink} href={catalog}><Icon name="back" size={16}/>{tr ? "Kataloğa dön" : "Back to catalog"}</a>
      {language && <a href={language} hrefLang={opposite.lang} lang={opposite.lang}>{tr ? "English" : "Türkçe"}</a>}
    </div>
    {signIn || loginPage ? <div className={s.wrap + " " + c.access + (sky ? " " + entry.layout : "")}>
      {!mode && <div className={c.art}>
        <Driver/>
        <h2>{tr ? "Dinleme alanın" : "Your listening space"}</h2>
        <p>{tr ? "Beğendiğin kulaklıkları kaydet, özelliklerini yan yana incele." :
          "Save headphones and compare their specifications side by side."}</p>
      </div>}
      {signIn ? <SignIn target={target} mode={mode || "login"} legacy={dashboard}
        playback={mode ? playback : undefined} identity={identity}/> : <>
        <div aria-hidden="true" className={entry.reserve}/>
        <div className={c.sheet}>
          <h1>{heading}</h1>
          {view.kind === "loading" ? <Pending tr={tr}/> :
            <><p role="alert">{identity}</p><button onClick={() => void run(c => c.refresh())}>{tr ? "Yenile" : "Refresh"}</button></>}
        </div>
      </>}
    </div> : <div className={s.wrap + " " + c.desk}>
      <nav className={c.side} aria-label={tr ? "Hesap bölümleri" : "Account sections"}>
        {(Object.keys(sections) as Area[]).map(key =>
          <a href={workspaceUrl(key,page,(key === "assistant" || key === "research") ? target.ids : [])!}
            key={key} aria-current={area === key ? "page" : undefined}>
            {key === "premium" ? tr ? "Premium üyelik" : "Premium plan" : sections[key][tr ? 0 : 1]}
            {key === "collection" && view.kind === "member" && view.collection && <span>{view.collection.length}</span>}
            {key === "notifications" && premium && unread !== null && <span>{unread}</span>}
          </a>)}
      </nav>
      <div className={c.body}>
        <span className={c.eyebrow} lang={restricted || preview ? "en" : undefined}>{restricted || preview ? "Premium" : tr ? "Dinleme alanı" : "Listening space"}</span>
        <h1>{title}</h1>
        {preview && <Preview target={target}/>}
        {view.kind === "loading" ? <Pending tr={tr} compact={preview}/> : <div className={c.status}>
          <output>{identity}</output>
          {view.kind === "member" && !shown("account","premium") && <small>{level}</small>}
          {view.kind === "member" && <button disabled={busy} onClick={() => void run(async () => tools?.leave("current"))}>{tr ? "Çıkış yap" : "Sign out"}</button>}
          <button disabled={busy} onClick={() => void run(c => usedChallenge() ? Promise.resolve(window.location.reload()) : c.refresh())}>{tr ? "Yenile" : "Refresh"}</button>
        </div>}
        {busy && view.kind !== "loading" && <Pending tr={tr} compact/>}
        {guest && <Guest target={target}/>}
        {area === "premium" && view.kind !== "member" && <p>{tr ? "Yeni üyelik satışı kapalı." : "Sales closed"}</p>}
        {view.kind === "member" && <>
          {shown("account","premium") && <div className={c.block}>
            <h2>{tr ? "Üyeliğim" : "Membership"}</h2>
            <p>{level}</p>
            {period && period.state !== "none" && <p>{periodLabels[period.state][tr ? 0 : 1]} {period.cadence === "monthly" ? tr ? "· Aylık" : "· Monthly" :
              period.cadence === "yearly" ? tr ? "· Yıllık" : "· Yearly" : ""}
              {period.paidUntil && <> · {tr ? "Ödenmiş süre sonu" : "Paid through"} <LocalTime value={period.paidUntil} tr={tr}/></>}</p>}
            <p>{view.sales === "closed" ? tr ? "Yeni üyelik satışı kapalı." : "Sales closed" : tr ? "Satış bilgisi alınamadı." : "Sales unavailable"}</p>
          </div>}
          {shown("collection") && <div className={c.block}>
            {view.collection?.length === 0 && <p>{tr ? "Henüz kayıtlı model yok." : "No saved models yet."}</p>}
            <a className={view.collection?.length === 0 ? c.collect : undefined} href={catalog}>{tr ? "Katalogdan ekle" : "Add from catalog"}</a>
            <p>{page.market} / {page.shipTo} · {page.currency}</p>
            {dashboard && <form onSubmit={event => {
              event.preventDefault();
              const id = new FormData(event.currentTarget).get("variant");
              if (typeof id === "string") void run(c => c.setCollected(id, true));
            }}>
              <label>Variant ID <input required name="variant" /></label>
              <button disabled={busy}>Save to collection</button>
            </form>}
            {view.collection === null ? <p>{tr ? "Koleksiyon alınamadı." : "Collection unavailable"}</p> :
              !view.collection.length ? null :
              <ul>{view.collection.slice(offset,offset+6).map(item => <li key={item.variantId}>
                <ProductLink id={item.variantId} page={page} resolve/>
                <button disabled={busy} onClick={() => void run(c => c.setCollected(item.variantId, false))}>{tr ? "Kaldır" : "Remove"}</button>
              </li>)}</ul>}
            {offset > 0 && <button onClick={() => move(offset-6)}>{tr ? "Önceki" : "Previous"}</button>}
            {view.collection && offset+6 < view.collection.length && <button onClick={() => move(offset+6)}>{tr ? "Sonraki" : "Next"}</button>}
          </div>}
          {shown("privacy") && <div className={c.block}>
            <p>{tr ? "Kaydedilmeyen sohbetler 24 saat sonra silinir." : "Unsaved chats are deleted after 24 hours."}</p>
            {view.save === null && <p role="alert">{tr ? "Kayıt tercihi alınamadı." : "History preference unavailable."}</p>}
            {view.save !== null && <button disabled={busy} onClick={() => void run(c => c.setHistory(!view.save))}>
              {view.save ? tr ? "Sohbet kaydını durdur" : "Stop saving new chats" : tr ? "Yeni sohbetleri kaydet" : "Save new chats"}
            </button>}
            <h2>{tr ? "Verilerini indir" : "Download your data"}</h2>
            {(["profile", "collection", "watches", "requests", "comments", "likes"] as const).map((section,i) =>
              <button key={section} disabled={busy} onClick={() => void download(section)}>
                {tr ? ["Profil","Koleksiyon","Takipler","İstekler","Yorumlar","Beğeniler"][i] + " · JSON" : "Export " + section}</button>)}
          </div>}
          {!preview && target.invalid ? <p role="alert">{tr ? "Seçim geçersiz. Katalogdan yeniden seç." : "Invalid selection. Select again in the catalog."}</p> :
            restricted && !premium ? <p>{tr ? "Bu bölüm için etkin Premium üyelik gerekiyor." : "This section requires active Premium."}{" "}
              <a href={workspaceUrl("premium",page)!}>{tr ? "Üyeliği incele" : "View membership"}</a></p> :
            !preview && tools && <AccountTools key={generation} reading={reading} api={tools} premium={premium} target={target} dashboard={dashboard} onUnread={setUnread}/>}
          {preview && <div className={c.links}><a className={m.plainLink} href={workspaceUrl(premium ? "history" : "premium",page)!}>
            {premium ? tr ? "Önceki raporlar" : "Previous reports" : tr ? "Üyeliği incele" : "View membership"}
          </a></div>}
        </>}
        {area === "premium" && <Plans target={target}/>}
        <p role="status">{notice}</p>
      </div>
    </div>}
  </div>;
}
