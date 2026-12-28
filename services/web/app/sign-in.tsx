import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ComponentProps } from "react";
import { HumanCheck, type Challenge } from "./challenge";
import { Refusal, authenticate, codeClock, codeGap, codeLife, lapsedCheckpoint, passwordError, registrationError, restoreCheckpoint, signInOptions,
  type Checkpoint, type Operation, type Reason } from "./access";
import { arrival, carriedStep, entryUrl, googleSelection, mailConfirmed, rememberGoogle, workspaceUrl, type Entry, type Workspace } from "./journey";
import { useDeparture, useRegistration } from "./Studio";
import { AccountError } from "./account";
import { Icon } from "./Icons";
import { Pending, Send, refusals, retryIn, retryName } from "./Pending";
import c from "./studio.module.css";
import m from "./motion.module.css";
import { Starlight, type Playback } from "./Starlight";
import entry from "./starlight.module.css";

type Clock = ReturnType<typeof codeClock>;

/** Keeps a step in this history entry: its name, when it began and the times of its code. Nothing that was typed. */
function rememberStep(step?: Checkpoint, clock?: Clock) {
  const state = { ...history.state };
  if (step) state.check = { step, time:state.check?.step === step ? state.check.time : Date.now(), ...clock };
  else delete state.check;
  history.replaceState(state, "", location.pathname + location.hash);
}

/** Asks for a new code. It stays shut until its time and shows what is left, read from the clock on every tick, so a
 * tab that was away is right again within a second. Its name never changes, so nothing is read out each second. */
function Again({ tr, open, shut, sending, send }: { tr: boolean; open: number; shut: boolean; sending?: string; send: () => void }) {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  const left = Math.ceil((open - Date.now()) / 1000), waiting = left > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [waiting, open]);
  return <Send tr={tr} own="code" sending={sending} type="button" disabled={shut || waiting} onClick={send}>
    {tr ? "Yeni kod gönder" : "Send a new code"}
    <span aria-hidden="true">{waiting && Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0")}</span>
  </Send>;
}

/** A password field with a button that shows what was typed. Only the type of the field changes: its name, its
 * autofill hint and its text stay. A pointer leaves the focus in the field. Every send hides the text again. */
function Secret({ tr, label, ...field }: { tr: boolean; label: string } & Omit<ComponentProps<"input">, "type" | "ref" | "required">) {
  const [shown, show] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const form = input.current!.form!, hide = () => show(false);
    form.addEventListener("submit", hide);
    return () => form.removeEventListener("submit", hide);
  }, []);
  return <div className={c.secret}>
    {/* The button stands outside the label, so the field keeps its own name. A shown password is plain text to the
      browser, so its spelling service and the corrections of a phone keyboard are turned off. */}
    <label>{label}<input {...field} ref={input} type={shown ? "text" : "password"} required
      spellCheck={false} autoCapitalize="none" autoCorrect="off"/></label>
    <button type="button" aria-label={(tr ? "Göster: " : "Show: ") + label} aria-pressed={shown}
      onMouseDown={event => event.preventDefault()} onClick={() => show(!shown)}><Icon name="eye" size={18}/></button>
  </div>;
}

export function SignIn({ target, mode, legacy, playback, identity, reason = "", leave }: {
  target: Workspace; mode: Entry; legacy: boolean; playback?: Playback; identity: string; reason?: string; leave: () => void;
}) {
  const { page, area, ids } = target;
  const tr = page.lang === "tr", open = useRegistration();
  const [check, setCheck] = useState(() => {
    if (location.pathname === "/account" && location.search === "?factor=required") return "google-factor" as const;
    if (location.search === "?verify=google") return "google-check" as const;
    // A step that came along from the page's other language settles in this history entry.
    const carried = carriedStep("consume");
    if (carried && !history.state?.check) history.replaceState({ ...history.state, check:carried }, "");
    return restoreCheckpoint(history.state?.check);
  });
  const step = check === "email" || check === "forgot" || check === "reset" ? check :
    check === "factor" || check === "google-factor" ? "authenticator" : mode;
  const registration = step === "register";
  const credentials = registration || step === "login";
  // The two steps that wait for a mailed code, and the two that live on the sign-in page without being its form.
  const mailed = step === "email" || step === "reset", aside = step === "forgot" || step === "reset";
  const [clock, setClock] = useState(() => codeClock(history.state?.check));
  // The button that was pressed last waits while its request runs and while the browser leaves for the next page.
  const [pressed, press] = useState<"form" | "google" | "code">(), [running, run] = useState(false), [leaving, go] = useDeparture();
  const busy = running || leaving, sending = busy ? pressed : undefined;
  const gone = tr ? "Kayıt süresi doldu. Formu yeniden gönder." : "Registration expired. Submit the form again.";
  const [notice, setNotice] = useState(() => {
    // A step that ran out of time left its mark in this history entry. The first form is back, so say why.
    const lapsed = lapsedCheckpoint(history.state?.check);
    return lapsed === "email" ? gone : !lapsed || lapsed === "forgot" || lapsed === "reset" ? reason :
      tr ? "Doğrulama adımının süresi doldu. Yeniden giriş yap." : "The verification step expired. Sign in again.";
  });
  const [invalid, setInvalid] = useState<keyof typeof messages>();
  const [adult, setAdult] = useState(false);
  const age = useRef<HTMLInputElement>(null);
  const [challenge, setChallenge] = useState<Challenge>();
  const [captcha, setCaptcha] = useState("");
  const [google, setGoogle] = useState("");
  const [loading, setLoading] = useState(credentials);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [remember, setRemember] = useState(() =>
    step === "login" && check === "google-check" && rememberGoogle("read"));
  const pending = useRef<AbortController | null>(null);
  const first = useRef<HTMLInputElement>(null);
  const sheet = useRef<HTMLFormElement>(null);
  const live = useRef<HTMLParagraphElement>(null);
  // The address typed for a code, at registration or for a reset. It lives in this page only, so a new reset code needs it typed again after a reload.
  const address = useRef("");
  const moved = useRef(false);
  const messages = {
    adult: tr ? "Devam etmek için yaşını onayla." : "Confirm your age to continue.",
    code: tr ? "Kod sekiz karakter olmalı." : "The code has eight characters.",
    username: tr ? "3-32 karakter kullan. Harf veya rakamla başla." : "Use 3-32 characters. Start with a letter or digit.",
    email: tr ? "Geçerli bir e-posta adresi gir." : "Enter a valid email address.",
    password: tr ? "15-256 karakter ve en az iki farklı karakter kullan." : "Use 15-256 characters with at least two different characters.",
    confirmation: tr ? "Parolalar eşleşmiyor." : "Passwords do not match.",
    // An account that came through Google has no name or address here.
    account_not_found: (step === "login" ? tr ? "Bu e-posta ya da kullanıcı adıyla hesap bulunamadı." : "No account has this email or username." :
      tr ? "Bu e-postayla hesap bulunamadı." : "No account has this email.") +
      (google ? tr ? " Google ile kaydolduysan Google ile giriş yap." : " If you signed up with Google, sign in with Google." : ""),
    password_wrong: tr ? "Parola yanlış." : "Wrong password.",
    username_taken: tr ? "Bu kullanıcı adı alınmış." : "This username is taken.",
    email_taken: tr ? "Bu e-postayla bir hesap var. Giriş yap." : "This email has an account. Sign in.",
    mail_failed: tr ? "Kodu gönderemedik. Yeniden dene." : "We could not send the code. Try again."
  } satisfies Record<Reason, string> & Record<string, string>;
  /** The field that a refusal of the server is about. The other messages carry the name of their field. */
  const place: Partial<Record<keyof typeof messages, string>> = { account_not_found:step === "login" ? "identifier" : "email",
    password_wrong:"password", username_taken:"username", email_taken:"email" };
  useEffect(() => {
    if (location.search) rememberStep(check);
    // A mark that is no longer a step has been told above. Another load is then an ordinary visit.
    else if (!check && history.state?.check) rememberStep();
    if (registration || check !== "google-check") rememberGoogle("clear");
    if (!check) googleSelection("clear", location);
    // The other language is another document. A step in progress moves there with the reader and leaves this entry,
    // so the way back finds no half step. A click that opens another tab takes nothing along.
    const carry = (event: MouseEvent) => {
      if (!history.state?.check || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
          !(event.target as Element).closest("a[hreflang]")) return;
      carriedStep("save", history.state.check);
      rememberStep();
    };
    document.addEventListener("click", carry);
    return () => { document.removeEventListener("click", carry); pending.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!credentials) { setLoading(false); setFailed(false); first.current?.focus(); return; }
    // A form that came back in place takes the focus its step held.
    if (moved.current) first.current?.focus();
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
  }, [step, attempt]);
  useEffect(() => {
    if (!mailed) return;
    const timer = setTimeout(() => setNotice(tr ? "Kodun süresi doldu. Yeni kod gönder." : "The code expired. Send a new code."),
      Math.max(0, clock.sent + codeLife - Date.now()));
    return () => clearTimeout(timer);
  }, [mailed, clock.sent]);

  /** Takes away what the last answer said and asked for. It keeps its place until the next one is there: gone with the press, it would move the
   * button. A page that leaves takes it along, and one that was stopped on the way does not show it again. */
  function clear() { setNotice(""); setInvalid(undefined); setCaptcha(""); setChallenge(undefined); }
  useLayoutEffect(() => leaving ? clear : undefined, [leaving]);

  /** Opens a step in place and keeps it in this history entry. Without a step the page's own form comes back. */
  function move(next?: Checkpoint, times?: Clock) {
    rememberStep(next, times);
    if (times) setClock(times);
    setInvalid(undefined);
    setChallenge(undefined);
    moved.current = true;
    setCheck(next);
  }
  /** A link that changes the step in place. Its address is this page, so a new tab opens the sign-in form. */
  const turn = (next?: Checkpoint) => (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (!busy) { setNotice(""); move(next); }
  };

  /** Both ways to an account ask for the age first. Without the tick nothing is sent. */
  function unconfirmed() {
    if (!registration || adult) return false;
    setNotice("");
    setInvalid("adult");
    age.current?.focus();
    return true;
  }

  async function submit(form: HTMLFormElement) {
    if (pending.current || busy || unconfirmed()) return;
    const fields = new FormData(form);
    const field = (key: string) => String(fields.get(key) ?? "");
    const signup = { username:field("username"), email:field("email"),
      password:field("password"), confirmation:field("confirmation") };
    // A pasted code may carry spaces. They go before the length is judged.
    const typed = field("code").replace(/\s/g, "");
    const error = registration ? registrationError(signup) : mailed && [...typed].length !== 8 ? "code" :
      step === "reset" ? passwordError(signup.password, signup.confirmation) : null;
    if (error) {
      setNotice("");
      setInvalid(error);
      (form.elements.namedItem(error) as HTMLInputElement).focus();
      return;
    }
    rememberGoogle("clear");
    if (check !== "google-factor") googleSelection("clear",location);
    const proof = challenge?.action === step ? captcha : undefined;
    if (step === "forgot" || registration) address.current = signup.email;
    await request(step === "login" ? {
      path:"/auth/login", body:{ identifier:field("identifier"), password:field("password"),
        remember:fields.has("remember"), captcha:proof }
    } : step === "register" ? {
      path:"/auth/register", body:{ ...signup, adult:true, captcha:proof, language:page.lang }
    } : step === "forgot" ? forgot() : step === "reset" ? {
      path:"/auth/password/reset", body:{ code:typed, password:signup.password, confirmation:signup.confirmation }
    } : step === "email" ? { path:"/auth/verify-email", body:{ code:typed } } : { path:"/auth/factor", body:{ code:field("code") } });
  }

  /** The request for a reset code, to the address this page holds and with the human check it may have asked for. */
  const forgot = (): Operation => ({ path:"/auth/password/forgot",
    body:{ email:address.current, language:page.lang, captcha:challenge?.action === "forgot" ? captcha : undefined } });

  /** A new code. The server knows the address of a registration. A reset has it only in this page. */
  function again() {
    if (pending.current || busy) return;
    if (step === "reset" && !address.current) { setNotice(""); move("forgot"); return; }
    // The button shuts for a minute once the code is out. Focus moves first, so it never falls to the page.
    first.current?.focus();
    void request(step === "reset" ? forgot() : { path:"/auth/register/resend" }, true);
  }

  /** One request at a time: the form's own step, or a new code. Each answer moves the step or says why not. */
  async function request(action: Operation, resent = false) {
    const controller = new AbortController();
    pending.current = controller;
    press(resent ? "code" : "form");
    run(true);
    try {
      const result = await authenticate(fetch, action, controller.signal, true);
      if (controller.signal.aborted) return;
      if (result.next === "member" || result.next === "login" && step !== "reset") go();
      else clear();
      const now = Date.now(), fresh = { sent:now, open:now + codeGap };
      if (result.next === "member") {
        rememberStep();
        const destination = check === "google-factor" ? googleSelection("consume",location) : null;
        leave();
        location.replace(arrival(destination || (legacy ? null : target.back ?? workspaceUrl(area,page,ids))));
      } else if (result.next === "login" && step === "reset") {
        // The password changed and nobody is signed in. The sign-in form says so until the next request or reload.
        address.current = "";
        move();
        setNotice(tr ? "Parolan değişti. Giriş yap." : "Password changed. Sign in.");
      } else if (result.next === "login") {
        rememberStep();
        mailConfirmed("save");
        location.replace(entryUrl("login",target));
      } else if (result.next === "captcha") {
        setChallenge(result);
        setNotice(tr ? "Doğrulamayı tamamlayıp yeniden dene." : "Complete verification and submit again.");
        // The button shuts until the check is answered. Focus moves first, so it never falls to the page.
        live.current?.focus();
      } else if (resent) {
        // The earlier code is void. The field empties for the new one.
        move(check, fresh);
        if (first.current) first.current.value = "";
        setNotice(tr ? "Yeni kod gönderildi." : "A new code was sent.");
      } else if (result.next === "authenticator") move("factor");
      else move(result.next, fresh);
    } catch (error) {
      if (controller.signal.aborted) return;
      clear();
      const status = error instanceof AccountError ? error.status : 0;
      const why = error instanceof Refusal ? error.reason : undefined;
      const wait = error instanceof AccountError && error.retryAfter;
      // A refused new code tells when the next one may be asked for. The button stays shut until then.
      if (resent && wait) move(check, { sent:clock.sent, open:Date.now() + wait * 1000 });
      // The pending registration is over, also when somebody else has its name or address by now. Its form comes back.
      const over = step === "email" && (resent && status === 401 || !!why && !!place[why]);
      if (over) { rememberStep(); setCheck(undefined); }
      if (status === 422 && step === "forgot") { setInvalid("email"); first.current?.focus(); return; }
      // The server named the field. A step without that field says it in its own line.
      const field = why && place[why] && sheet.current?.elements.namedItem(place[why]);
      if (field instanceof HTMLInputElement) { setInvalid(why); field.focus(); return; }
      // A limit on new passwords ends with the code itself, so waiting would not help.
      const spent = step === "reset" && !resent && wait && wait >= 600;
      setNotice(spent ? tr ? "Deneme hakkın doldu. Yeni kod iste." : "No tries left. Ask for a new code." :
        status === 429 ? wait ? retryIn(wait, tr) : tr ? "Biraz bekleyip yeniden dene." : "Wait before trying again." :
        why ? messages[why] : over ? gone :
        status === 401 ? credentials ? tr ? "Giriş bilgilerini kontrol et." : "Check your sign-in details." :
          mailed ? tr ? "Kod yanlış ya da süresi dolmuş. Yeni kod iste." : "The code is wrong or expired. Ask for a new code." :
          tr ? "Kodu kontrol et veya yeniden başla." : "Check the code or start again." :
        status === 422 ? step === "reset" ? tr ? "Bu parola olmaz. Adından ve e-postandan farklı, daha zor bir parola seç." :
            "Not this password. Choose a harder one, unlike your name and email." :
          tr ? "Bilgilerini ve parolanı kontrol et." : "Check your details and password." :
        tr ? "İşlem tamamlanamadı. Yeniden dene." : "Request failed. Try again.");
      live.current?.focus();
    } finally {
      pending.current = null;
      run(false);
    }
  }

  const refused = invalid && (place[invalid] ?? invalid);
  function errors(field: string) {
    return refused === field && !busy ? { "aria-invalid":true, "aria-describedby":"access-error" } : {};
  }
  // The message stands with the field it is about.
  // An answer that repeats it is a new element, so it is told again.
  const told = (field: string) => invalid && refused === field &&
    <p key={Number(busy)} id="access-error" role="alert" data-past={busy || undefined}>{messages[invalid]}</p>;
  const enter = tr ? "E-postana gelen sekiz karakterli kodu gir." : "Enter the eight-character code from your email.";
  const [title, lead] = {
    login: [tr ? "Giriş yap" : "Sign in"], register:[tr ? "Hesap oluştur" : "Create account"],
    email: [tr ? "E-postanı doğrula" : "Verify your email", enter],
    authenticator:[tr ? "İki adımlı doğrulama" : "Two-step verification"],
    forgot: [tr ? "Parolanı sıfırla" : "Reset your password", tr ? "Hesabının e-postasını gir." : "Enter your account's email."],
    reset: [tr ? "Yeni parola belirle" : "Set a new password", enter]
  }[step];
  const ready = credentials && !legacy && !check && !busy && !loading && !failed &&
    !challenge && !invalid && !notice;
  const link = ready ? c.switchEntry + " " + m.plainLink : c.switchEntry;
  const widget = challenge && <HumanCheck tr={tr} request={challenge} accept={setCaptcha}/>;
  const form = <div className={ready ? c.auth + " " + m.readyEntry : c.auth}>
    <h1>{title}</h1>
    {lead && <p>{lead}</p>}
    {/* The typed address, while this page still remembers it. */}
    {mailed && address.current && <p>{tr ? "Yazdığın adres" : "Address you entered"} · <span translate="no">{address.current}</span></p>}
    {step === "login" && history.state?.registered && <p role="status">{history.state.registered === "mail" ?
      tr ? "E-posta doğrulandı. Giriş yap." : "Email confirmed. Sign in." :
      history.state.registered === "none" ? (tr ? "Bu Google hesabıyla kayıt yok." : "This Google account is not registered here.") +
        (open ? tr ? " Hesap oluştur." : " Create an account." : "") :
      tr ? "Kayıt tamamlandı. Google ile giriş yap." : "Registration complete. Sign in with Google."}</p>}
    {step === "login" && !open && <p>{tr ? "Yeni kayıt şu an kapalı." : "Registration is closed right now."}</p>}
    {/* The question stands before both ways, and above the place that waits for the options, so it never moves. */}
    {registration && <>
      <label className={c.remember}><input ref={age} type="checkbox" name="adult" required checked={adult} {...errors("adult")} onChange={event => {
        setAdult(event.currentTarget.checked);
        setInvalid(undefined);
      }}/>
      {tr ? "18 yaşında ya da daha büyüğüm." : "I am 18 or older."}</label>
      {told("adult")}
    </>}
    {loading && (playback ? <div className={entry.options}><Pending tr={tr} compact/></div> : <Pending tr={tr} compact/>)}
    {credentials && failed && <div role="alert">
      <p>{tr ? "Giriş seçenekleri alınamadı." : "Sign-in options unavailable."}</p>
      <button disabled={busy || loading} onClick={() => retry(n => n+1)}>{retryName(tr)}</button>
    </div>}
    {credentials && google && <>
      <form method="post" action="/auth/google" onSubmit={event => {
        if (busy || pending.current || unconfirmed()) { event.preventDefault(); return; }
        rememberGoogle(remember && !registration && challenge?.action !== "google" ? "save" : "clear");
        // The fixed address is no place to return to, so only a section page saves one.
        if (challenge?.action !== "google" && !legacy) {
          const [pathname, selection] = (workspaceUrl(area,page,ids) ?? "").split("#");
          googleSelection("save", { pathname, hash:"#"+selection, back:target.back });
        }
        rememberStep();
        press("google");
        go();
      }}>
        <input type="hidden" name="__RequestVerificationToken" value={google}/>
        <input type="hidden" name="remember" value={String(!registration && remember)}/>
        <input type="hidden" name="web" value="true"/>
        <input type="hidden" name={registration ? "registerLanguage" : "language"} value={page.lang}/>
        {registration && <input type="hidden" name="adult" value={String(adult)}/>}
        {challenge?.action === "google" && <input type="hidden" name="captcha" value={captcha}/>}
        <Send tr={tr} own="google" sending={sending} disabled={challenge?.action === "google" && !captcha} className={ready ? c.google + " " + m.entryAction : c.google}>
          {registration ? tr ? "Google ile hesap oluştur" : "Sign up with Google" :
            tr ? "Google ile giriş yap" : "Continue with Google"}<Icon name="expand" size={16}/>
        </Send>
      </form>
      <div className={c.divider}>{tr ? "veya" : "or"}</div>
    </>}
    <form key={step} ref={sheet} method="post" {...refusals(tr, name => name === "email" ? messages.email : undefined)}
      onChange={() => setInvalid(undefined)} onSubmit={event => {
      event.preventDefault();
      void submit(event.currentTarget);
    }}>
      {registration && <>
        <label>{tr ? "Kullanıcı adı" : "Username"}
          <input ref={first} name="username" autoComplete="username" required {...errors("username")} aria-details="name-guide"/></label>
        <small id="name-guide">{tr ? "İngilizce harf, rakam, nokta, alt çizgi veya kısa çizgi kullan." :
          "Use English letters, numbers, dots, _ or -."}</small>
        {told("username")}
      </>}
      {(registration || step === "forgot") && <>
        <label>{tr ? "E-posta" : "Email"}
          <input ref={registration ? undefined : first} name="email" type="email" autoComplete="email" required
            defaultValue={registration ? undefined : address.current} {...errors("email")}/></label>
        {told("email")}
      </>}
      {step === "login" && <><label>{tr ? "E-posta veya kullanıcı adı" : "Email or username"}
        <input ref={first} name="identifier" autoComplete="username" required {...errors("identifier")}/></label>
        {told("identifier")}</>}
      {!credentials && step !== "forgot" && <>
        <label>{mailed ? tr ? "E-posta kodu" : "Email code" : tr ? "Doğrulama veya kurtarma kodu" : "Authenticator or recovery code"}
          {/* A pasted code may carry spaces, so the field does not cut a mailed code at eight. */}
          <input ref={first} name="code" maxLength={mailed ? 64 : 32} autoComplete="one-time-code" required
            {...(mailed && { autoCapitalize:"characters", autoCorrect:"off", spellCheck:false })} {...errors("code")}/></label>
        {told("code")}
      </>}
      {(credentials || step === "reset") && <>
        <Secret tr={tr} label={step === "reset" ? tr ? "Yeni parola" : "New password" : tr ? "Parola" : "Password"}
          name="password" {...errors("password")} autoComplete={step === "login" ? "current-password" : "new-password"}/>
        {step === "login" ? <>{told("password")}<div className={c.help}>
          <label className={c.remember}><input type="checkbox" name="remember" checked={remember} onChange={event => {
            setRemember(event.currentTarget.checked);
            if (check === "google-check") rememberGoogle(event.currentTarget.checked ? "save" : "clear");
          }}/>
          {tr ? "Beni 30 gün hatırla" : "Remember me for 30 days"}</label>
          <a className={link} href={entryUrl("login",target)} onClick={turn("forgot")}>{tr ? "Parolamı unuttum" : "Forgot password"}</a>
        </div></> : <>
          <small>{tr ? "15-256 karakter kullan." : "Use 15-256 characters."}</small>
          {told("password")}
          <Secret tr={tr} label={step === "reset" ? tr ? "Yeni parolayı doğrula" : "Confirm new password" : tr ? "Parolayı doğrula" : "Confirm password"}
            name="confirmation" autoComplete="new-password" {...errors("confirmation")}/>
          {told("confirmation")}
        </>}
      </>}
      {step !== "reset" && widget}
      <Send tr={tr} own="form" sending={sending} disabled={loading || (challenge?.action === step && !captcha)}
        className={ready ? c.submit + " " + m.entryAction : c.submit} type="submit">
        {tr ? "Devam et" : "Continue"} <Icon name="arrow"/>
      </Send>
    </form>
    <p role="status" ref={live} tabIndex={-1} data-past={busy || undefined}>{notice && <span key={Number(busy)}>{notice}</span>}</p>
    {mailed && <>
      {/* In a reset the human check belongs to the new code, so it stands with that button. */}
      {step === "reset" && widget}
      <Again tr={tr} open={clock.open} shut={!!challenge && !captcha} sending={sending} send={again}/>
    </>}
    {step === "reset" && <><a className={link} href={entryUrl("login",target)} onClick={turn("forgot")}>
      {tr ? "Adresi değiştir" : "Change address"}</a>{" "}</>}
    {(open || step !== "login") && <a href={entryUrl(step === "login" ? "register" : "login",target)} className={link}
      onClick={aside ? turn() : () => {
        // An answer that is still on its way must not write the step back into the entry being left.
        pending.current?.abort();
        googleSelection("clear",location); rememberGoogle("clear"); rememberStep();
      }}>
      {step === "login" ? tr ? "Hesap oluştur" : "Create account" : tr ? "Girişe dön" : "Back to sign in"}
    </a>}
  </div>;
  return <>
    {playback && <Starlight tr={tr} ready={ready} playback={playback}/>}
    <div className={playback ? c.sheet + " " + entry.glass : c.sheet}>
      {form}
      {legacy && <small className={c.state}>{identity}</small>}
    </div>
  </>;
}
