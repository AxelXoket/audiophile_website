import { useEffect, useRef, useState } from "react";
import { usedChallenge } from "./challenge";
import { SignIn } from "./sign-in";
import { actions, type RetryMemory } from "./actions";
import { AccountTools } from "./tools";
import { createAccount, AccountError, premiumVisible, type Panel, type Section } from "./account";

export default function Member() {
  const [view, setView] = useState<Panel>({ kind: "loading" });
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [reserved, setReserved] = useState(false);
  const [generation, advance] = useState(0);
  const active = useRef<ReturnType<typeof createAccount> | null>(null);
  const retry = useRef<RetryMemory>({});
  const [tools, setTools] = useState<ReturnType<typeof actions> | null>(null);

  useEffect(() => {
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("account-change");
    const reset = () => {
      active.current?.clear();
      active.current = null;
      setNotice("");
      setBusy(false);
      if (document.visibilityState === "hidden") return;
      if (usedChallenge()) return window.location.replace("/account");
      const current = createAccount(fetch, state => {
        if (active.current !== current) return;
        setReserved(false);
        advance(n => n + 1);
        if (state.kind === "signed-out") retry.current = {};
        if (state.kind === "member") {
          if (window.location.hash === "#signed-in") {
            history.replaceState(history.state, "", "/account");
            channel?.postMessage("refresh");
          }
          const session = current.session();
          const premium = premiumVisible(state, Date.now());
          if (retry.current.saved?.tag !== session.scopeTag || (state.period && !premium))
            retry.current = {};
          setTools(actions(session, setReserved, premium ? retry.current : undefined));
        } else setTools(null);
        setView(state);
      });
      active.current = current;
      void current.refresh();
    };
    const leave = () => {
      active.current?.clear();
      active.current = null;
      setNotice("");
      setBusy(false);
    };
    const resume = (event: PageTransitionEvent) => { if (event.persisted) reset(); };
    if (channel) channel.onmessage = reset;
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", resume);
    reset();
    return () => {
      channel?.close();
      document.removeEventListener("visibilitychange", reset);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", resume);
      const current = active.current;
      active.current = null;
      current?.clear();
    };
  }, []);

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
      await action(current);
    } catch (error) {
      if (current !== active.current) return;
      setNotice(error instanceof AccountError && error.status === 409 ? "Restart this export section." :
        error instanceof AccountError && error.status === 403 ? "Sign in again." : "Request failed.");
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
      if (more) setNotice("Download the next page.");
    });
  }

  return <>
    <h1>Account</h1>
    <output>{view.kind}</output>
    {view.kind === "signed-out" && <SignIn />}
    {view.kind === "member" && <>
      <button disabled={busy} onClick={() => void run(async () => tools?.leave("current"))}>Sign out</button>
      <p>{view.period ? (premiumVisible(view, Date.now()) ? "Premium" : "Free") : "Membership unavailable"}</p>
      <p>{view.sales === "closed" ? "Sales closed" : "Sales unavailable"}</p>
      <form onSubmit={event => {
        event.preventDefault();
        if (reserved) return;
        const id = new FormData(event.currentTarget).get("variant");
        if (typeof id === "string") void run(c => c.setCollected(id, true));
      }}>
        <label>Variant ID <input required name="variant" /></label>
        <button disabled={busy || reserved}>Save to collection</button>
      </form>
      {view.collection === null ? <p>Collection unavailable</p> :
        <ul>{view.collection.map(item => <li key={item.variantId}>
          {item.variantId} <button disabled={busy || reserved} onClick={() => void run(c => c.setCollected(item.variantId, false))}>Remove</button>
        </li>)}</ul>}
      {view.save !== null && <button disabled={busy || reserved} onClick={() => void run(c => c.setHistory(!view.save))}>
        {view.save ? "Stop saving new chats" : "Save new chats"}
      </button>}
      {(["profile", "collection", "watches", "requests", "comments", "likes"] as const).map(section =>
        <button key={section} disabled={busy || reserved} onClick={() => void download(section)}>Export {section}</button>)}
      {tools && <AccountTools key={generation} api={tools} premium={premiumVisible(view, Date.now())} />}
    </>}
    <button disabled={busy || reserved} onClick={() => void run(c => usedChallenge() ? Promise.resolve(window.location.replace("/account")) : c.refresh())}>Refresh</button>
    <p role="status">{notice}</p>
  </>;
}
