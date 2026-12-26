import { useEffect, useRef, useState } from "react";
import { HumanCheck, type Challenge } from "./challenge";
import { authenticate, lapsedCheckpoint, registrationError, restoreCheckpoint, signInOptions, type Checkpoint, type RegistrationField } from "./access";
import { arrival, entryUrl, googleSelection, mailConfirmed, rememberGoogle, workspaceUrl, type Entry, type Workspace } from "./journey";
import { AccountError } from "./account";
import { Icon } from "./Icons";
import { Pending, refusals, retryIn } from "./Pending";
import c from "./studio.module.css";
import m from "./motion.module.css";
import { Starlight, type Playback } from "./Starlight";
import entry from "./starlight.module.css";

function rememberStep(step?: Checkpoint) {
  const state = { ...history.state };
  if (step) state.check = { step, time:Date.now() };
  else delete state.check;
  history.replaceState(state, "", location.pathname + location.hash);
}

export function SignIn({ target, mode, legacy, playback, identity, reason = "", leave }: {
  target: Workspace; mode: Entry; legacy: boolean; playback?: Playback; identity: string; reason?: string; leave: () => void;
}) {
  const { page, area, ids } = target;
  const tr = page.lang === "tr";
  const [check, setCheck] = useState(() => {
    if (location.pathname === "/account" && location.search === "?factor=required") return "google-factor" as const;
    if (location.search === "?verify=google") return "google-check" as const;
    return restoreCheckpoint(history.state?.check);
  });
  const step = check === "email" ? "email" : check === "factor" || check === "google-factor" ? "authenticator" : mode;
  const registration = step === "register";
  const credentials = registration || step === "login";
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(() => {
    // A step that ran out of time left its mark in this history entry. The first form is back, so say why.
    const lapsed = lapsedCheckpoint(history.state?.check);
    return lapsed === "email" ? tr ? "Kodun süresi doldu. Formu yeniden gönder." : "The code expired. Submit the form again." :
      lapsed ? tr ? "Doğrulama adımının süresi doldu. Yeniden giriş yap." : "The verification step expired. Sign in again." : reason;
  });
  const [invalid, setInvalid] = useState<RegistrationField>();
  const [challenge, setChallenge] = useState<Challenge>();
  const [captcha, setCaptcha] = useState("");
  const [google, setGoogle] = useState("");
  const [loading, setLoading] = useState(credentials);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [remember, setRemember] = useState(() =>
    step === "login" && check === "google-check" && rememberGoogle("read"));
  const pending = useRef<AbortController | null>(null);
  const code = useRef<HTMLInputElement>(null);
  const live = useRef<HTMLParagraphElement>(null);
  const messages = {
    username: tr ? "3-32 karakter kullan. Harf veya rakamla başla." : "Use 3-32 characters. Start with a letter or digit.",
    email: tr ? "Geçerli bir e-posta adresi gir." : "Enter a valid email address.",
    password: tr ? "15-256 karakter ve en az iki farklı karakter kullan." : "Use 15-256 characters with at least two different characters.",
    confirmation: tr ? "Parolalar eşleşmiyor." : "Passwords do not match."
  };
  useEffect(() => {
    if (location.search) rememberStep(check);
    // A mark that is no longer a step has been told above. Another load is then an ordinary visit.
    else if (!check && history.state?.check) rememberStep();
    if (registration || check !== "google-check") rememberGoogle("clear");
    if (!check) googleSelection("clear", location);
    return () => pending.current?.abort();
  }, []);
  useEffect(() => {
    if (!credentials) { code.current?.focus(); return; }
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    void signInOptions(fetch, controller.signal).then(options => {
      if (controller.signal.aborted) return;
      if (check === "google-check") {
        if (!options.google || !options.challengeSiteKey) { setFailed(true); return; }
        setChallenge({ action:"google", siteKey:options.challengeSiteKey });
      }
      if (options.google) setGoogle(options.csrfToken);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [credentials, attempt]);

  async function submit(form: HTMLFormElement) {
    if (pending.current || busy) return;
    const fields = new FormData(form);
    const field = (key: string) => String(fields.get(key) ?? "");
    const signup = { username:field("username"), email:field("email"),
      password:field("password"), confirmation:field("confirmation") };
    const error = registration && registrationError(signup);
    setNotice("");
    if (error) {
      setInvalid(error);
      (form.elements.namedItem(error) as HTMLInputElement).focus();
      return;
    }
    setInvalid(undefined);
    rememberGoogle("clear");
    if (check !== "google-factor") googleSelection("clear",location);
    const controller = new AbortController();
    pending.current = controller;
    const proof = challenge?.action === step ? captcha : undefined;
    setCaptcha("");
    setChallenge(undefined);
    setBusy(true);
    let navigating = false;
    try {
      const result = await authenticate(fetch, step === "login" ? {
        path:"/auth/login", body:{ identifier:field("identifier"), password:field("password"),
          remember:fields.has("remember"), captcha:proof }
      } : step === "register" ? {
        path:"/auth/register", body:{ ...signup, captcha:proof }
      } : { path:step === "email" ? "/auth/verify-email" : "/auth/factor", body:{ code:field("code") } },
      controller.signal, true);
      if (controller.signal.aborted) return;
      if (result.next === "member") {
        rememberStep();
        const destination = check === "google-factor" ? googleSelection("consume",location) : null;
        navigating = true;
        leave();
        location.replace(arrival(destination || (legacy ? null : workspaceUrl(area,page,ids))));
      } else if (result.next === "login") {
        rememberStep();
        mailConfirmed("save");
        navigating = true;
        location.replace(entryUrl("login",target));
      } else if (result.next === "captcha") {
        setChallenge(result);
        setNotice(tr ? "Doğrulamayı tamamlayıp yeniden dene." : "Complete verification and submit again.");
      } else {
        const next = result.next === "email" ? "email" : "factor";
        rememberStep(next);
        setCheck(next);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = error instanceof AccountError ? error.status : 0;
      const wait = error instanceof AccountError && error.retryAfter;
      setNotice(status === 429 ? wait ? retryIn(wait, tr) : tr ? "Biraz bekleyip tekrar dene." : "Wait before trying again." :
        status === 401 ? credentials ? tr ? "Giriş bilgilerini kontrol et." : "Check your sign-in details." :
          tr ? "Kodu kontrol et veya yeniden başla." : "Check the code or start again." :
        status === 422 ? tr ? "Bilgilerini ve parolanı kontrol et." : "Check your details and password." :
        tr ? "İşlem tamamlanamadı. Tekrar dene." : "Request failed. Try again.");
      live.current?.focus();
    } finally {
      pending.current = null;
      if (!controller.signal.aborted && !navigating) setBusy(false);
    }
  }

  function errors(key: RegistrationField) {
    return invalid === key ? { "aria-invalid":true, "aria-describedby":"access-error" } : {};
  }
  // The message stands with the field it is about.
  const told = (key: RegistrationField) => invalid === key && <p id="access-error" role="alert">{messages[key]}</p>;
  const title = {
    login: tr ? "Giriş yap" : "Sign in", register:tr ? "Hesap oluştur" : "Create account",
    email: tr ? "E-postanı doğrula" : "Verify your email",
    authenticator:tr ? "İki adımlı doğrulama" : "Two-step verification"
  }[step];
  const ready = credentials && !legacy && !check && !busy && !loading && !failed &&
    !challenge && !invalid && !notice;
  const form = <div className={ready ? c.auth + " " + m.readyEntry : c.auth}>
    <h1>{title}</h1>
    {step === "email" && <p>{tr ? "E-postana gelen sekiz karakterli kodu gir." : "Enter the eight-character code from your email."}</p>}
    {step === "login" && history.state?.registered && <p role="status">{history.state.registered === "mail" ?
      tr ? "E-posta doğrulandı. Giriş yap." : "Email confirmed. Sign in." :
      tr ? "Kayıt tamamlandı. Google ile giriş yap." : "Registration complete. Sign in with Google."}</p>}
    {loading && (playback ? <div className={entry.options}><Pending tr={tr} compact/></div> : <Pending tr={tr} compact/>)}
    {credentials && failed && <div role="alert">
      <p>{tr ? "Giriş seçenekleri alınamadı." : "Sign-in options unavailable."}</p>
      <button disabled={busy || loading} onClick={() => retry(n => n+1)}>{tr ? "Tekrar dene" : "Try again"}</button>
    </div>}
    {credentials && google && <>
      <form method="post" action="/auth/google" onSubmit={event => {
        if (busy || pending.current) { event.preventDefault(); return; }
        rememberGoogle(remember && !registration && challenge?.action !== "google" ? "save" : "clear");
        // The fixed address is no place to return to, so only a section page saves one.
        if (challenge?.action !== "google" && !legacy) {
          const [pathname, selection] = (workspaceUrl(area,page,ids) ?? "").split("#");
          googleSelection("save", { pathname, hash:"#"+selection });
        }
        rememberStep();
        setBusy(true);
      }}>
        <input type="hidden" name="__RequestVerificationToken" value={google}/>
        <input type="hidden" name="remember" value={String(!registration && remember)}/>
        <input type="hidden" name="web" value="true"/>
        {registration && <input type="hidden" name="registerLanguage" value={page.lang}/>}
        {challenge?.action === "google" && <input type="hidden" name="captcha" value={captcha}/>}
        <button disabled={busy || (challenge?.action === "google" && !captcha)} className={ready ? c.google + " " + m.entryAction : c.google}>
          {registration ? tr ? "Google ile hesap oluştur" : "Sign up with Google" :
            tr ? "Google ile giriş yap" : "Continue with Google"}<Icon name="expand" size={16}/>
        </button>
      </form>
      <div className={c.divider}>{tr ? "veya" : "or"}</div>
    </>}
    <form key={step} method="post" {...refusals(tr, name => name === "email" ? messages.email : undefined)}
      onChange={() => setInvalid(undefined)} onSubmit={event => {
      event.preventDefault();
      void submit(event.currentTarget);
    }}>
      {registration && <>
        <label>{tr ? "Kullanıcı adı" : "Username"}
          <input name="username" autoComplete="username" required {...errors("username")} aria-details="name-guide"/></label>
        <small id="name-guide">{tr ? "İngilizce harf, rakam, nokta, alt çizgi veya kısa çizgi kullan." :
          "Use English letters, numbers, dots, _ or -."}</small>
        {told("username")}
        <label>{tr ? "E-posta" : "Email"}
          <input name="email" type="email" autoComplete="email" required {...errors("email")}/></label>
        {told("email")}
      </>}
      {step === "login" && <label>{tr ? "E-posta veya kullanıcı adı" : "Email or username"}
        <input name="identifier" autoComplete="username" required/></label>}
      {credentials ? <>
        <label>{tr ? "Parola" : "Password"}
          <input type="password" name="password" required {...errors("password")}
            autoComplete={registration ? "new-password" : "current-password"}/></label>
        {registration ? <>
          <small>{tr ? "15-256 karakter kullan." : "Use 15-256 characters."}</small>
          {told("password")}
          <label>{tr ? "Parolayı doğrula" : "Confirm password"}
            <input type="password" name="confirmation" autoComplete="new-password" required {...errors("confirmation")}/></label>
          {told("confirmation")}
        </> : <label className={c.remember}><input type="checkbox" name="remember" checked={remember} onChange={event => {
            setRemember(event.currentTarget.checked);
            if (check === "google-check") rememberGoogle(event.currentTarget.checked ? "save" : "clear");
          }}/>
          {tr ? "Beni 30 gün hatırla" : "Remember me for 30 days"}</label>}
      </> : <label>{step === "email" ? tr ? "E-posta kodu" : "Email code" :
        tr ? "Doğrulama veya kurtarma kodu" : "Authenticator or recovery code"}
        <input ref={code} name="code" maxLength={step === "email" ? 8 : 32} autoComplete="one-time-code" required/></label>}
      {challenge && <HumanCheck tr={tr} request={challenge} accept={setCaptcha}/>}
      <button disabled={busy || loading || (challenge?.action === step && !captcha)} className={ready ? c.submit + " " + m.entryAction : c.submit} type="submit">
        {tr ? "Devam et" : "Continue"} <Icon name="arrow"/>
      </button>
    </form>
    {busy && <Pending tr={tr} compact/>}
    <p role="status" ref={live} tabIndex={-1}>{notice}</p>
    <a href={entryUrl(step === "login" ? "register" : "login",target)} className={ready ? c.switchEntry + " " + m.plainLink : c.switchEntry}
      onClick={() => { googleSelection("clear",location); rememberGoogle("clear"); rememberStep(); }}>
      {step === "login" ? tr ? "Hesap oluştur" : "Create account" : tr ? "Girişe dön" : "Back to sign in"}
    </a>
  </div>;
  return <>
    {playback && <Starlight tr={tr} ready={ready} playback={playback}/>}
    <div className={playback ? c.sheet + " " + entry.glass : c.sheet}>
      {form}
      {legacy && <small className={c.state}>{identity}</small>}
    </div>
  </>;
}
