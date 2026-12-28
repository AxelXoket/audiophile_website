import { LocalTime } from "./Reading";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { Masthead } from "./CatalogViews";
import { ProductLink } from "./Reading";
import { browseUrl } from "./catalogDesign";
import { drawingNote, drawingOf } from "./illustrations";
import { arrival, entryTarget, entryUrl, googleSelection, linkTarget, mailConfirmed, rememberGoogle, sections, topPlace, workspace, workspaceUrl, type Area, type Entry } from "./journey";
import s from "./atelier.module.css";
import c from "./studio.module.css";
import m from "./motion.module.css";
import { usePlayback } from "./Starlight";
import entry from "./starlight.module.css";
import { usedChallenge } from "./challenge";
import { SignIn } from "./sign-in";
import { actions } from "./actions";
import { passFocus, Pending, retryName, Send, useBusy } from "./Pending";
import { Driver, Guest, Plans, Preview, useRegistration } from "./Studio";
import { AccountTools, saveFile } from "./tools";
import { createAccount, AccountError, premiumVisible, type Panel, type Section } from "./account";

// The parts of an account download, in the order of their buttons.
const parts = { profile: "Profil", collection: "Koleksiyon", watches: "Takipler", requests: "İstekler", comments: "Yorumlar", likes: "Beğeniler" } satisfies Record<Section, string>;
const periodLabels = {
  active: ["Etkin", "Active"], paid: ["Ödendi", "Paid"],
  ending: ["Dönem sonunda bitecek", "Ends after this period"],
  past_due: ["Ödeme gecikti", "Payment overdue"], expired: ["Sona erdi", "Expired"],
  revoked: ["Erişim kaldırıldı", "Access revoked"], pending: ["Beklemede", "Pending"]
} as const;
/** How long a tab out of sight keeps what is private. */
const kept = 5*60000;

export default function Member() {
  const path = useLocation().pathname;
  // With registration closed its address carries the sign-in form, and the form says why. The address stays as typed,
  // so a reload asks again and shows the registration form once it is open.
  const shut = !useRegistration() && path.endsWith("/register");
  const mode: Entry | undefined = path.endsWith("/login") || shut ? "login" : path.endsWith("/register") ? "register" : undefined;
  const [target, setTarget] = useState(() => workspace(path,""));
  const [unread, setUnread] = useState<number | null>(null);
  const [offset, move] = useState(0);
  const [view, setView] = useState<Panel>({ kind: "loading" });
  // Rechecking identity discards the form. The motion choice lasts until this page closes.
  const playback = usePlayback();
  const [notice, setNotice] = useState("");
  const [generation, advance] = useState(0);
  const [onward, setOnward] = useState("");
  const [again, setAgain] = useState(false);
  // The parts whose download has more pages to come.
  const [further, setFurther] = useState<Section[]>([]);
  const active = useRef<ReturnType<typeof createAccount> | null>(null);
  const departing = useRef(false);
  const stage = useRef<Panel["kind"]>("loading");
  // Ends with the sign-in on the page.
  const session = useRef<AbortSignal | undefined>(undefined);
  const reading = useRef<{id:string; tag:string} | null>(null);
  const [tools, setTools] = useState<ReturnType<typeof actions> | null>(null);
  // What is private is out of sight while the tab is, and until the server has named the same sign-in again. It is not thrown away for five minutes.
  const [away, veil] = useState<"waiting" | "failed">();
  const asked = useRef(0), stand = useRef<Element | null>(null), saves = useRef<BroadcastChannel | null>(null);
  const { area, page } = target, tr = page.lang === "tr", busy = useBusy(tr);

  /** Reads the account again behind the page. The last answer says whether what is out of sight may come back. A page out of sight waits for its return. */
  async function look() {
    const current = active.current, ask = ++asked.current;
    const answered = !!current && await current.renew();
    if (current !== active.current || ask !== asked.current) return false;
    if (document.visibilityState !== "hidden") veil(state => answered || stage.current !== "member" ? undefined : state && "failed");
    return answered;
  }

  // A hidden field loses the focus. It takes it back with its words.
  useEffect(() => {
    if (away) return;
    if (document.activeElement === document.body && stand.current instanceof HTMLElement) stand.current.focus({preventScroll:true});
    stand.current = null;
  }, [away]);

  useEffect(() => {
    reading.current = null;
    // Google leads back here after a registration, or when nobody has registered its account.
    const returned = ["#registered","#unregistered"].indexOf(location.hash);
    if (mode === "login" && returned >= 0) {
      const destination = googleSelection("consume",location);
      const next = destination ? linkTarget(destination) : workspace(path,"");
      history.replaceState({ ...history.state, registered:returned ? "none" : true }, "", entryUrl("login",next));
    }
    if (mode === "login" && mailConfirmed("consume")) history.replaceState({ ...history.state, registered:"mail" }, "");
    const selection = () => mode ? entryTarget(path,location.hash) : workspace(path,location.hash);
    setTarget(selection());
    const [channel, shelf] = typeof BroadcastChannel === "undefined" ? [null,null] :
      ["account-change","catalog-saved"].map(name => new BroadcastChannel(name));
    saves.current = shelf;
    let since = 0, limit: ReturnType<typeof setTimeout> | undefined;
    // The account lets go of the page: its view, its lists, its words, the place of the focus and every request end here.
    const leave = () => {
      clearTimeout(limit);
      stand.current = null;
      active.current?.clear();
      active.current = null;
    };
    const reset = () => {
      // This page hears its own sign-in. A reload here would cancel the way to the next page.
      if (departing.current) return;
      leave();
      veil(undefined);
      setUnread(null);
      move(0);
      setNotice("");
      if (document.visibilityState === "hidden") return;
      const current = createAccount(fetch, state => {
        // On the way to another page an answer that comes late changes nothing any more.
        if (active.current !== current || departing.current) return;
        stage.current = state.kind;
        const now = state.kind === "member" ? current.session() : undefined;
        // News within one sign-in, such as a removed model, leaves the lists, the forms and the downloads of the page alone.
        const same = !!now && now.signal === session.current;
        session.current = now?.signal;
        if (now) setAgain(false);
        // The account drops its download cursors whenever it leaves the member view, also for a moment while it reads again.
        else setFurther([]);
        if (!same) {
          busy.clear();
          setNotice("");
          move(0);
          setUnread(null);
          advance(n => n + 1);
        }
        if (state.kind === "signed-out") {
          reading.current = null;
        }
        if (state.kind === "member") {
          rememberGoogle("clear");
          if (path === "/account") {
            // The fixed address has no page for a member. A place saved in this tab before Google leads there,
            // and a Google return without one opens the home page. Any other visit opens the account page.
            const returned = !location.search && location.hash === "#signed-in";
            const saved = googleSelection("consume",location);
            // The fixed address is drawn in one language, and the account page opens in that same one.
            const next = saved || returned ? arrival(saved) : "/" + workspace(path,"").page.lang + "/account";
            if (returned) {
              // Without the mark a reload of this address is an ordinary visit.
              history.replaceState(history.state, "", "/account");
              channel?.postMessage("refresh");
            }
            // A later account answer must not replace the address chosen here.
            departing.current = true;
            setOnward(next);
            location.replace(next);
            return;
          }
          if (mode) {
            // A member has no use for a sign-in address. The catalog or product address named with it opens, or else
            // the section, or the account page, at its own address.
            const { area, page, ids, back } = selection();
            location.replace(back ?? workspaceUrl(area, page, ids)!);
            return;
          }
          // A human check leaves its script behind. An account is never drawn beside it, so the page lets go of it and loads anew first.
          if (usedChallenge()) {
            leave();
            return window.location.reload();
          }
          const rows = state.collection?.length;
          if (rows !== undefined) move(n => Math.min(n,Math.max(0,Math.ceil(rows/6)*6-6)));
          const premium = premiumVisible(state, Date.now());
          if (!premium || reading.current?.tag !== now!.scopeTag) reading.current = null;
          // A refused step reads the account again. Here that read is a quiet one, so the lists and what else runs stay.
          if (!same) setTools(actions({ ...now!, recheck:look }));
        } else setTools(null);
        // The sign-in form stays while a guest's account is read again. What was typed must not go when the tab returns.
        const form = mode || selection().area === "account";
        setView(shown => form && state.kind === "loading" && shown.kind === "signed-out" ? shown : state);
      });
      active.current = current;
      void current.refresh();
    };
    // Only a page restored from the back-forward cache has left and come back.
    const resume = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      departing.current = false;
      reset();
    };
    // The reader left the tab or came back to it.
    const turn = async () => {
      if (departing.current) return;
      if (!active.current) return reset();
      if (document.visibilityState === "hidden") {
        // Without a first answer nothing stands here yet, and the return starts anew.
        if (stage.current === "loading") return leave();
        since = Date.now();
        clearTimeout(limit);
        // A guest has nothing to hide. A member can also have come in while the tab was out of sight.
        limit = setTimeout(() => { if (stage.current === "member") leave(); },kept);
        // A second look away before the answer finds the focus gone already.
        stand.current ??= document.activeElement;
        return veil("waiting");
      }
      clearTimeout(limit);
      // A machine that slept has not run the clock of the page.
      if (stage.current === "member" && Date.now()-since > kept) return reset();
      await look();
    };
    const select = () => {
      reading.current = null;
      setTarget(selection());
      reset();
    };
    if (channel) channel.onmessage = () => {
      rememberGoogle("clear");
      reset();
    };
    // A model saved or removed in another tab. A page out of sight reads the account on its return anyway.
    if (shelf) shelf.onmessage = () => { if (stage.current === "member" && document.visibilityState !== "hidden") void look(); };
    window.addEventListener("hashchange", select);
    document.addEventListener("visibilitychange", turn);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", resume);
    reset();
    return () => {
      channel?.close();
      shelf?.close();
      window.removeEventListener("hashchange", select);
      document.removeEventListener("visibilitychange", turn);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", resume);
      clearTimeout(limit);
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
    // A page out of sight reads the account on its return.
    const timer = setTimeout(() => { if (document.visibilityState !== "hidden") void active.current?.refresh(true); }, Math.min(remaining, 2147483647));
    return () => clearTimeout(timer);
  }, [view]);

  // A step that asks for a fresh sign-in is refused while the session stays open. The request has read the
  // account again by then, and the page says what to do. A session that the server closed cannot do the step at all.
  function refused(status: number) {
    if (status !== 403) return setAgain(true);
    setNotice(fresh);
  }

  const run = (thing: string, own: string, action: (controller: NonNullable<typeof active.current>) => Promise<unknown>) => busy.hold(thing, own, async () => {
    const current = active.current, own = session.current;
    if (!current) return;
    // What became of a press is news for the sign-in that it was made under, and for nobody after it.
    const gone = () => current !== active.current || own !== session.current;
    // The advice to sign in again holds the button of the way out. Both stay while that button waits, and through another try to read the account.
    if (thing !== "exit" && thing !== "account") setNotice("");
    try {
      // A change that closed the session asks for no second try. The page already says why it closed.
      if (await action(current) === false && !gone())
        setNotice(tr ? "Değişiklik kaydedilemedi. Yeniden dene." : "Could not save. Try again.");
    } catch (error) {
      // A session that the server closed has already changed the page, and the page says why.
      if (gone()) return;
      const status = error instanceof AccountError ? error.status : 0;
      if (status === 403) return refused(403);
      setNotice(status === 409 ? tr ? "Bu bölümü baştan indir." : "Restart this export section." :
        tr ? "İstek tamamlanamadı." : "Request failed.");
    }
  });

  // The account is read again beside whatever else runs. The page itself says what is still missing after it.
  const retry = <Send {...busy.send("account","read again")} onClick={() => void run("account","read again",async () => { await look(); })}>{retryName(tr)}</Send>;
  const signOut = () => run("exit","current",async () => tools?.leave("current"));

  function remove(button: HTMLElement, id: string) {
    void run("model " + id,"remove",async current => {
      const done = await current.setCollected(id, false);
      if (done) {
        passFocus(button);
        saves.current?.postMessage("refresh");
      }
      return done;
    });
  }

  function download(section: Section) {
    // A part keeps its mark until its last page, or until the server asks to start it over.
    const mark = (more: boolean) => setFurther(list => [...list.filter(item => item !== section), ...(more ? [section] : [])]);
    return run("part " + section, "load", async current => {
      const { file, more } = await current.exportPage(section).catch(error => {
        if (error instanceof AccountError && error.status === 409) mark(false);
        throw error;
      });
      if (current !== active.current) return;
      saveFile(file, section + ".json");
      mark(more);
      if (more) setNotice(tr ? parts[section] + ": sonraki sayfayı indir." : "Download the next page of " + section + ".");
    });
  }

  const fresh = tr ? "Çıkış yapıp yeniden giriş yap. Bu işlem yeni giriş ister." : "Sign out, then sign in again. This step needs a fresh sign-in.";
  const title = sections[area][tr ? 0 : 1];
  const place = topPlace(area);
  const siblings = (Object.keys(sections) as Area[]).filter(key => topPlace(key) === place);
  const catalog = browseUrl(page, {});
  const premium = view.kind === "member" && premiumVisible(view, Date.now());
  const restricted = area === "watches" || area === "notifications";
  // A Premium section refuses a member whose Premium ended. The page says that itself, and a new sign-in would not help.
  const told = notice === fresh && restricted && !premium ? "" : notice;
  const preview = area === "research" || area === "assistant";
  const shown = (...names: Area[]) => names.includes(area);
  const period = view.kind === "member" && view.period;
  // The saved models on this page of the list, each with the drawing of exactly that variant where one exists.
  const saved = (view.kind === "member" && view.collection || []).slice(offset,offset+6)
    .map(item => ({ item, art: drawingOf(item.variantId) }));

  const level = period ? premium ? "Premium" : tr ? "Ücretsiz" : "Free" : tr ? "Üyelik alınamadı" : "Membership unavailable";
  const access = mode || area === "account";
  const guest = view.kind === "signed-out";
  // What the top bar knows about the reader. It keeps the last answer while the account is read again or cannot be read, so its account item does not change back and forth.
  const reader = useRef<boolean | undefined>(undefined);
  if (view.kind === "member") reader.current = true; else if (guest) reader.current = false;
  const over = !guest ? "" : again ? tr ? "İşlem tamamlanmadı. Yeniden giriş yap, sonra yeniden dene." : "That did not go through. Sign in again and retry." :
    view.ended ? tr ? "Oturumun sona erdi. Yeniden giriş yap." : "Your session ended. Sign in again." : "";
  const opposite = { ...page, lang:tr ? "en" as const : "tr" as const };
  const language = mode ? entryUrl(mode,{ ...target,page:opposite }) : workspaceUrl(area,opposite,target.ids);
  const silent = tr ? "Hesap servisi şu an cevap vermiyor." : "The account service is not answering right now.";
  const identity = view.kind === "member" ? tr ? "Oturum açık" : "Signed in" :
    guest ? tr ? "Oturum kapalı" : "Signed out" :
      view.kind === "unavailable" ? silent : "";
  // A member may be known while one part of the answer is missing. Name that part and offer another read.
  const gap = view.kind !== "member" ? "" : [
    area === "collection" && !view.collection && (tr ? "Koleksiyon alınamadı" : "Collection unavailable"),
    area === "privacy" && view.save === null && (tr ? "Kayıt tercihi alınamadı" : "History preference unavailable"),
    !view.period && level
  ].filter(Boolean).join(" · ");
  const signIn = access && guest;
  // A preview shows nothing of the member but the way to their plan.
  const veiled = view.kind === "member" && !preview ? away : undefined;
  const heading = mode ? mode === "login" ? tr ? "Giriş yap" : "Sign in" : tr ? "Hesap oluştur" : "Create account" : title;
  const loginPage = mode && view.kind !== "member";
  const ready = !signIn && !loginPage && (guest || view.kind === "member");
  const sky = mode && signIn;
  return <div className={sky ? s.site + " " + entry.cosmos : ready ? s.site + " " + m.ready : s.site}>
    <Masthead tr={tr} page={page} other={language} back={catalog} place={loginPage ? undefined : place} inside={area !== place} member={reader.current}/>
    {signIn || loginPage ? <div className={s.wrap + " " + c.access + (sky ? " " + entry.layout : "")}>
      {!mode && <div className={c.art}>
        <Driver/>
        <h2>{tr ? "Dinleme alanın" : "Your listening space"}</h2>
        <p>{tr ? "Beğendiğin kulaklıkları kaydet, özelliklerini yan yana incele." :
          "Save headphones and compare their specifications side by side."}</p>
      </div>}
      {signIn ? <SignIn target={target} mode={mode || "login"} legacy={path === "/account"}
        playback={mode ? playback : undefined} identity={identity} reason={over} leave={() => { departing.current = true; }}/> : <>
        <div aria-hidden="true" className={entry.reserve}/>
        <div className={c.sheet}>
          <h1>{heading}</h1>
          {view.kind === "loading" ? <Pending tr={tr}/> :
            <><p role="alert">{identity}</p>{retry}</>}
        </div>
      </>}
    </div> : access && view.kind === "loading" ? <><Pending tr={tr}/><div className={s.wrap + " " + c.unsettled}><h1>{title}</h1>
      {onward && <a className={m.plainLink} href={onward}>{tr ? "Devam et" : "Continue"}</a>}</div></> :
    <div className={s.wrap + " " + c.desk} data-away={veiled}>
      {siblings.length > 1 && <nav className={c.side} aria-label={tr ? "Hesap bölümleri" : "Account sections"}>
        {siblings.map(key =>
          <a href={workspaceUrl(key,page,(key === "assistant" || key === "research") ? target.ids : [])!}
            key={key} className={s.raised} aria-current={area === key ? "page" : undefined}>
            {key === "premium" ? tr ? "Premium üyelik" : "Premium plan" : sections[key][tr ? 0 : 1]}
            {key === "notifications" && premium && unread !== null && <span>{unread}</span>}
          </a>)}
      </nav>}
      <div className={c.body}>
        <span className={c.eyebrow} lang={restricted || preview ? "en" : undefined}>{restricted || preview ? "Premium" : tr ? "Dinleme alanı" : "Listening space"}</span>
        <h1>{title}{area === "collection" && view.kind === "member" && !!view.collection?.length && <span aria-hidden="true">{view.collection.length}</span>}</h1>
        {veiled && <div className={c.back}>{veiled === "waiting" ? <Pending tr={tr} compact/> :
          <div className={c.status}><output>{silent}</output>{retry}</div>}</div>}
        {guest && (!preview || over) && <Guest target={target} reason={over}/>}
        {preview && <Preview target={target} premium={view.kind === "loading" ? undefined : premium} guest={guest && !over}/>}
        {view.kind === "loading" ? preview && <Pending tr={tr} compact/> : (access || gap || view.kind === "unavailable") && <div className={c.status}>
          <output>{access ? identity : gap || identity}</output>
          {view.kind === "member" && access && <Send {...busy.send("exit","current")} onClick={() => void signOut()}>{tr ? "Çıkış yap" : "Sign out"}</Send>}
          {(gap || view.kind !== "member") && retry}
        </div>}
        {area === "premium" && guest && <p>{tr ? "Yeni üyelik satışı kapalı." : "New membership sales are closed."}</p>}
        {view.kind === "member" && <>
          {shown("account","premium") && <div className={c.block}>
            <h2>{tr ? "Üyeliğim" : "Membership"}</h2>
            <p>{level}</p>
            {period && period.state !== "none" && <p>{periodLabels[period.state][tr ? 0 : 1]} {period.cadence === "monthly" ? tr ? "· Aylık" : "· Monthly" :
              period.cadence === "yearly" ? tr ? "· Yıllık" : "· Yearly" : ""}
              {period.paidUntil && <> · {tr ? "Ödenmiş süre sonu" : "Paid through"} <LocalTime value={period.paidUntil} tr={tr}/></>}</p>}
            {/* Sales concern a member who is known to have no Premium. A Premium member reads the state of the own membership above. */}
            {period && !premium && <p>{view.sales === "closed" ? tr ? "Yeni üyelik satışı kapalı." : "New membership sales are closed." : tr ? "Satış bilgisi alınamadı." : "Sales unavailable"}</p>}
          </div>}
          {shown("collection") && <div className={c.block}>
            {view.collection?.length === 0 && <p>{tr ? "Henüz kayıtlı model yok." : "No saved models yet."}</p>}
            <a className={view.collection?.length === 0 ? c.collect+" "+s.tune : c.add} href={catalog}>{tr ? "Katalogdan ekle" : "Add from catalog"}</a>
            {saved.length > 0 && <ul>{saved.map(({ item, art }) => <li key={item.variantId}>
              {/* The picture decorates, so it has no name of its own: the name of the model stands beside it. */}
              {art && <img className={c.portrait} src={art} alt="" width="384" height="384" decoding="async"/>}
              {/* One item of the row: the name and, under it, the line on what the model is. */}
              <span><ProductLink id={item.variantId} page={page} resolve about gone={!item.available}/></span>
              <Send {...busy.send("model " + item.variantId,"remove")} onClick={event => remove(event.currentTarget, item.variantId)}>{tr ? "Kaldır" : "Remove"}</Send>
            </li>)}</ul>}
            {saved.some(row => row.art) && <p><small>{drawingNote(tr)}</small></p>}
            {offset > 0 && <button onClick={() => move(offset-6)}>{tr ? "Önceki" : "Previous"}</button>}
            {view.collection && offset+6 < view.collection.length && <button onClick={() => move(offset+6)}>{tr ? "Sonraki" : "Next"}</button>}
          </div>}
          {shown("privacy") && <div className={c.block}>
            <p>{tr ? "Kaydedilmeyen sohbetler 24 saat sonra silinir." : "Unsaved chats are deleted after 24 hours."}</p>
            {view.save !== null && <p>{tr ? "Sohbet kaydı" : "Chat saving"} · {view.save ? tr ? "Açık" : "On" : tr ? "Kapalı" : "Off"}</p>}
            {view.save !== null && <Send {...busy.send("chats","save")} onClick={() => void run("chats","save",c => c.setHistory(!view.save))}>
              {view.save ? tr ? "Sohbet kaydını durdur" : "Stop saving new chats" : tr ? "Yeni sohbetleri kaydet" : "Save new chats"}
            </Send>}
            <h2>{tr ? "Verilerini indir" : "Download your data"}</h2>
            <p>{tr ? "Her düğme bir bölümü JSON dosyası olarak indirir." : "Each button downloads one part as a JSON file."}</p>
            {(Object.keys(parts) as Section[]).map(section =>
              <Send key={section} {...busy.send("part " + section,"load")} onClick={() => void download(section)}>
                {further.includes(section) ? tr ? parts[section] + " · sonraki sayfa" : "Next page of " + section :
                  tr ? parts[section] + " · JSON" : "Export " + section}</Send>)}
          </div>}
          {!preview && target.invalid ? <p role="alert">{tr ? "Seçim geçersiz. Katalogdan yeniden seç." : "Invalid selection. Select again in the catalog."}</p> :
            restricted && !premium ? period && <p>{tr ? "Bu bölüm için etkin Premium üyelik gerekiyor." : "This section requires active Premium."}{" "}
              <a href={workspaceUrl("premium",page)!}>{tr ? "Üyeliği incele" : "View membership"}</a></p> :
            !preview && tools && <AccountTools key={generation} away={!!away} busy={busy} reading={reading} api={tools} premium={premium} target={target} onUnread={setUnread} refused={refused}/>}
        </>}
        {area === "premium" && <Plans target={target}/>}
        <p role="status">{told}</p>
        {/* The account page has its own sign-out button. Every other page gets one with this advice. */}
        {told === fresh && view.kind === "member" && !access &&
          <Send {...busy.send("exit","current")} onClick={() => void signOut()}>{tr ? "Çıkış yap" : "Sign out"}</Send>}
      </div>
    </div>}
    {view.kind === "loading" && !access && !preview && <Pending tr={tr}/>}
  </div>;
}
