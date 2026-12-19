import { useEffect, useRef, useState } from "react";
import { HumanCheck, type Challenge } from "./challenge";
import { authenticate, signInOptions } from "./access";
import { AccountError } from "./account";

type Step = "login" | "register" | "email" | "authenticator";

export function SignIn() {
  const [step, setStep] = useState<Step>("login");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [challenge, setChallenge] = useState<Challenge>();
  const [captcha, setCaptcha] = useState("");
  const [google, setGoogle] = useState("");
  const remember = useRef<HTMLInputElement>(null);
  const googleForm = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams(location.search);
    if (query.has("factor") || query.has("verify")) window.history.replaceState(null, "", "/account");
    if (query.get("factor") === "required") setStep("authenticator");
    void signInOptions(fetch, controller.signal).then(options => {
      if (controller.signal.aborted || !options.google) return;
      setGoogle(options.csrfToken);
      if (query.get("verify") === "google" && options.challengeSiteKey)
        setChallenge({ action: "google", siteKey: options.challengeSiteKey });
    }).catch(() => {});
    return () => controller.abort();
  }, []);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function submit(form: HTMLFormElement) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const fields = new FormData(form);
    const proof = challenge?.action === step ? captcha : undefined;
    setCaptcha("");
    setChallenge(undefined);
    const field = (key: string) => String(fields.get(key) ?? "");
    setBusy(true);
    setNotice("");
    try {
      const result = await authenticate(fetch, step === "login" ? {
        path: "/auth/login", body: { identifier: field("identifier"), password: field("password"),
          remember: fields.has("remember"), captcha: proof }
      } : step === "register" ? {
        path: "/auth/register", body: { username: field("username"), email: field("email"),
          password: field("password"), confirmation: field("confirmation"), captcha: proof }
      } : { path: step === "email" ? "/auth/verify-email" : "/auth/factor", body: { code: field("code") } },
      controller.signal, true);
      if (controller.signal.aborted) return;
      if (result.next === "member") {
        window.location.replace("/account");
      } else if (result.next === "captcha") {
        setChallenge(result);
        setNotice("Complete verification and submit again.");
      }
      else setStep(result.next);
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(error instanceof AccountError && error.status === 429 ? "Wait before trying again." : "Request failed.");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <>
    <form key={step} method="post" onSubmit={event => {
      event.preventDefault();
      void submit(event.currentTarget);
    }}>
      {step === "register" && <>
        <label>Username <input name="username" autoComplete="username" required /></label>
        <label>Email <input name="email" type="email" autoComplete="email" required /></label>
      </>}
      {step === "login" && <label>Email or username <input name="identifier" autoComplete="username" required /></label>}
      {step === "login" || step === "register" ? <>
        <label>Password <input type="password" name="password" required
          autoComplete={step === "login" ? "current-password" : "new-password"} /></label>
        {step === "register" ?
          <label>Confirm password <input type="password" name="confirmation" autoComplete="new-password" required /></label> :
          <label><input ref={remember} type="checkbox" name="remember" /> Remember me for 30 days</label>}
      </> : <label>{step === "email" ? "Email code" : "Authenticator or recovery code"}
        <input name="code" autoComplete="one-time-code" required /></label>}
      <button disabled={busy || (challenge?.action === step && !captcha)} type="submit">Continue</button>
    </form>
    {challenge && <HumanCheck request={challenge} accept={setCaptcha} />}
    {google && step === "login" && <form ref={googleForm} method="post" action="/auth/google"
      onSubmit={() => {
        const input = googleForm.current!.elements.namedItem("remember") as HTMLInputElement;
        input.value = String(!!remember.current?.checked);
      }}>
      <input type="hidden" name="__RequestVerificationToken" value={google} />
      <input type="hidden" name="remember" defaultValue="false" />
      <input type="hidden" name="web" value="true" />
      {challenge?.action === "google" && <input type="hidden" name="captcha" value={captcha} />}
      <button disabled={busy || (challenge?.action === "google" && !captcha)}>Continue with Google</button>
    </form>}
    <button disabled={busy} onClick={() => {
      setCaptcha("");
      setChallenge(undefined);
      setNotice("");
      setStep(step === "login" ? "register" : "login");
    }}>{step === "login" ? "Create account" : "Back to sign in"}</button>
    <p role="status">{notice}</p>
  </>;
}
