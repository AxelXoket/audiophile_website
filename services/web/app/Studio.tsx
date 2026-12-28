import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useRouteLoaderData } from "react-router";
import type { loader as documentLoader } from "./root";
import { SelectedModel } from "./Reading";
import { Crest, Icon } from "./Icons";
import { createAccount, type Panel } from "./account";
import { placeName } from "./catalogDesign";
import { entryUrl, sections, workspaceUrl, type Workspace } from "./journey";
import s from "./atelier.module.css";
import c from "./studio.module.css";
import m from "./motion.module.css";

export function useDeparture() {
  const [pending, setPending] = useState(false);
  const press = useRef<{ attempt?: Event } | null>(null), limit = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    const attempt = (event: Event) => { if (press.current) press.current.attempt = event; };
    const clear = (event: Event) => {
      // A new press cancels the navigation before it, and the page is still leaving. Only a stopped attempt of its own counts.
      // A page shown again has nothing left to wait for, whatever the press was doing.
      // Drawn at once: a page that comes back is seen, and pictured for the change of the page, before a later update would run.
      if (event.type === "pageshow" || !press.current || press.current.attempt?.defaultPrevented) flushSync(() => setPending(false));
    };
    const navigation = (window as Window & { navigation?:EventTarget }).navigation;
    navigation?.addEventListener("navigate", attempt);
    navigation?.addEventListener("navigateerror", clear);
    window.addEventListener("pageshow", clear);
    window.addEventListener("pagehide", clear);
    return () => {
      navigation?.removeEventListener("navigate", attempt);
      navigation?.removeEventListener("navigateerror", clear);
      window.removeEventListener("pageshow", clear);
      window.removeEventListener("pagehide", clear);
    };
  }, []);
  return [pending, () => {
    press.current = {};
    setTimeout(() => { press.current = null; });
    setPending(true);
    // The answer may open in another tab, and not every browser reports a stopped attempt. A page that is still here stops waiting.
    clearTimeout(limit.current);
    limit.current = setTimeout(() => setPending(false),10000);
  }] as const;
}

/** Reads the session once for the page, and beside it the collection unless `parts` is 0. A return to the tab and a save in another one read
 * again and change only what the new answer changes. Another login and a page that the browser freezes take everything away. */
export function useAccount(show: (view: Panel) => void, parts: 0 | 1 = 1) {
  const controller = useRef<ReturnType<typeof createAccount> | null>(null);
  const saved = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const channels = typeof BroadcastChannel === "undefined" ? [] :
      ["catalog-saved","account-change"].map(name => new BroadcastChannel(name));
    saved.current = channels[0] ?? null;
    const clear = () => {
      controller.current?.clear();
      controller.current = null;
    };
    const reset = () => {
      clear();
      if (document.hidden) return;
      const next = createAccount(fetch, view => { if (next === controller.current) show(view); }, parts);
      controller.current = next;
      void next.refresh();
    };
    const again = () => {
      if (!controller.current) reset();
      else if (!document.hidden) void controller.current.renew();
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) reset(); };
    // A save elsewhere is the same account. A sign-in or an exit is not, so nothing of the old one waits for the answer.
    for (const channel of channels) channel.onmessage = channel === saved.current ? again : reset;
    document.addEventListener("visibilitychange", again);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restore);
    reset();
    return () => {
      for (const channel of channels) channel.close();
      saved.current = null;
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restore);
      const old = controller.current;
      controller.current = null;
      old?.clear();
    };
  }, []);
  return { controller, saved };
}

/** Whether a new account can be made. Every way to registration asks here. */
export function useRegistration() {
  return useRouteLoaderData<typeof documentLoader>("root")?.registration !== false;
}

/** Whether the reader is a member, as far as the last answer goes. A guest has nothing to hide, so that answer holds during the next read. */
export const memberIn = (view: Panel, last?: boolean) =>
  view.kind === "member" || (view.kind === "signed-out" || view.kind === "loading" && last === false ? false : undefined);

/** The home page needs only the session and the number of saved models. A missing value means no answer. */
export function useMember(parts?: 0 | 1) {
  const [state, show] = useState<{ member?: boolean; saved?: number }>({});
  useAccount(view => show(last => ({ member:memberIn(view,last.member), saved:view.kind === "member" ? view.collection?.length : undefined })), parts);
  return state;
}

// Decorative driver assembly. It carries no model or measurement data.
export function Driver() {
  return <svg aria-hidden="true" className={c.driver} viewBox="0 0 500 300" fill="none" stroke="currentColor">
    <path strokeDasharray="5 6" opacity=".55" d="M12 150H488M122 40H378M122 260H378"/>
    {[110,148,208,298,356,390].map((x,i) => <g key={x} transform={"translate("+x+" 150) skewY(-12) scale(.59 1)"}>
      <circle r="107" fill="var(--ground)" fillOpacity=".62"/>
      <circle r="102" strokeWidth="2"/>
      <circle r="87" strokeWidth="1.5"/>
      {i===2 || i===4 ? Array.from({length:24},(_,j) =>
        <path key={j} transform={"rotate("+j*15+")"} d="M-3 31L-8 80L7 80L3 31Z" opacity=".75"/>) :
        [30,34,55,62,68,74,77].map(r => <circle key={r} r={r} opacity=".72"/>)}
      {Array.from({length:12},(_,j) => <circle key={j} transform={"rotate("+j*30+")"} cy="94" r="3"/>)}
      <circle r="27" stroke="var(--wave-hi)" strokeWidth="3"/>
    </g>)}
    <path d="M11 63H54L86 92M410 205L440 235H488M341 66L379 28H477" stroke="var(--wave-hi)"/>
    <circle cx="86" cy="92" r="3"/><circle cx="410" cy="205" r="3"/><circle cx="341" cy="66" r="3"/>
  </svg>;
}

/** `premium` is undefined while the account is read. The card keeps the row of its links free meanwhile. */
export function Preview({ target, premium, guest }: { target:Workspace; premium?:boolean; guest:boolean }) {
  const { area, ids, page } = target;
  const tr = page.lang === "tr";
  const research = area === "research";
  const samples = research ?
    tr ? ["Ölçümleri karşılaştır", "Teslimat fiyatlarını incele"] : ["Compare measurements", "Check delivered prices"] :
    tr ? ["Evde dinleme", "Yolculukta kullanım"] : ["Listening at home", "On the move"];
  return <>
    <div className={c.guest+" "+c.closed}>
      <p role="status">{research ? tr ? "Derin araştırma henüz kullanılamıyor." : "Deep research is not available yet." :
        tr ? "Asistan henüz kullanılamıyor." : "The assistant is not available yet."}</p>
      <p>{tr ? "Açıldığında Premium üyelik gerekecek." : "It will require Premium when it opens."}</p>
      <div className={c.links+" "+s.row}>
        {premium !== undefined && <a className={s.tune} href={workspaceUrl(premium ? "history" : "premium",page)!}>
          {premium ? tr ? "Önceki raporlar" : "Previous reports" : tr ? "Üyeliği incele" : "View membership"}<Icon name="arrow"/></a>}
        {guest && <a href={entryUrl("login",target)}>{tr ? "Giriş yap" : "Sign in"}</a>}
      </div>
    </div>
    {target.invalid && <p role="alert">{tr ? "Seçim geçersiz. Katalogdan yeniden seç." : "Invalid selection. Select again in the catalog."}</p>}
    {/* The sentence above says once that the page is closed. The panel repeats it neither as a label nor in its field. */}
    <div className={c.preview} inert aria-disabled="true" data-preview={area}>
      <div className={c.toolbar}>
        <span><Crest/>{sections[area][tr ? 0 : 1]}</span>
        <span>{placeName(page,tr)} · {page.currency}</span>
      </div>
      <div className={c.conversation}>
        <div className={c.bubble}>{research ? tr ? "Hangi kulaklıkları karşılaştırmak istersin?" : "Which headphones would you like to compare?" :
          tr ? "Nerede müzik dinliyorsun?" : "Where do you listen to music?"}</div>
        <div className={c.suggestions}>{samples.map(text => <button key={text} type="button" disabled>{text}</button>)}</div>
      </div>
      <fieldset disabled className={c.composer}>
        <legend>{tr ? "Seçilen modeller" : "Selected models"}</legend>
        <div>{ids.length ? ids.map(id => <SelectedModel key={id} id={id} page={page}/>) :
          <span><Icon name="plus" size={16}/>{tr ? "Model ekle" : "Add model"}</span>}</div>
        <textarea disabled readOnly aria-label={tr ? "Sorun" : "Question"}/>
        <div><select disabled value={area} aria-label={tr ? "İstek türü" : "Request type"}>
          <option value={area}>{sections[area][tr ? 0 : 1]}</option>
        </select>
        <button disabled type="button" aria-label={tr ? "Gönder" : "Send"}><Icon name="up"/></button></div>
      </fieldset>
    </div>
  </>;
}

export function Plans({ target }: {target:Workspace}) {
  const { page } = target;
  const tr = page.lang === "tr";
  return <>
    <p>{tr ? "Katalog, kıyas ve koleksiyon ücretsiz." : "Catalog, comparison and collection are free."}</p>
    <div className={c.plans}>
      <article>
        <span className={c.eyebrow}>{tr ? "Ücretsiz" : "Free"}</span>
        <h2>{tr ? "Kendi koleksiyonun" : "Your collection"}</h2>
        <p>{tr ? "Modelleri kaydet ve beş kulaklığa kadar karşılaştır." : "Save your picks and compare up to five headphones."}</p>
        <a className={m.plainLink} href={workspaceUrl("collection",page)!}>{tr ? "Koleksiyonum" : "My collection"}<Icon name="save"/></a>
      </article>
      <article>
        <span className={c.eyebrow} lang="en">Premium</span>
        <h2>{tr ? "Fiyat takibi" : "Price watches"}</h2>
        <p>{tr ? "Teslimat dahil hedef fiyatını belirle ve bildirimleri izle." : "Set a delivered price target and review alerts."}</p>
        <a className={m.nextLink} href={workspaceUrl("watches",page)!}>{tr ? "Takiplerim" : "My watches"}<Icon name="arrow"/></a>
      </article>
    </div>
    <p>{tr ? "Derin araştırma ve asistan henüz kullanılamıyor. Açıldıklarında Premium üyelik gerekecek." :
      "Deep research and the assistant are not available yet. They will require Premium when they open."}</p>
    <div className={c.links+" "+s.row}>{(["research","assistant"] as const).map(key =>
      <a key={key} href={workspaceUrl(key,page)!}>{sections[key][tr ? 0 : 1]} · {tr ? "Önizleme" : "Preview"}</a>)}</div>
  </>;
}

/** `reason` says why a member sees this again, in place of the invitation. */
export function Guest({ target, reason }: {target:Workspace; reason?:string}) {
  const tr = target.page.lang === "tr", open = useRegistration();
  return <div className={c.guest}>
    <p role={reason ? "status" : undefined}>{reason || (tr ? "Kişisel alanına erişmek için giriş yap." : "Sign in to access your account.")}</p>
    <div className={c.links+" "+s.row}>
      <a className={s.tune} href={entryUrl("login",target)}>{tr ? "Giriş yap" : "Sign in"} <Icon name="arrow"/></a>
      {open && <a href={entryUrl("register",target)}>{tr ? "Hesap oluştur" : "Create account"}</a>}
    </div>
  </div>;
}
