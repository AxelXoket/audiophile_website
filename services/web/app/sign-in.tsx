import { useEffect, useRef, useState } from "react";
import { authenticate } from "./access";
import { AccountError } from "./account";

type Step = "login" | "register" | "email" | "authenticator";

export function SignIn({ refresh }: { refresh: () => void }) {
  const [step, setStep] = useState<Step>("login");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function submit(form: HTMLFormElement) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const fields = new FormData(form);
    const field = (key: string) => String(fields.get(key) ?? "");
    setBusy(true);
    setNotice("");
    try {
      const result = await authenticate(fetch, step === "login" ? {
        path: "/auth/login", body: { identifier: field("identifier"), password: field("password"),
          remember: fields.has("remember") }
      } : step === "register" ? {
        path: "/auth/register", body: { username: field("username"), email: field("email"),
          password: field("password"), confirmation: field("confirmation") }
      } : { path: step === "email" ? "/auth/verify-email" : "/auth/factor", body: { code: field("code") } },
      controller.signal);
      if (controller.signal.aborted) return;
      if (result.next === "member") refresh();
      else if (result.next === "captcha") setNotice("Human verification required. Sign-in paused.");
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
          <label><input type="checkbox" name="remember" /> Remember me for 30 days</label>}
      </> : <label>{step === "email" ? "Email code" : "Authenticator or recovery code"}
        <input name="code" autoComplete="one-time-code" required /></label>}
      <button disabled={busy} type="submit">Continue</button>
    </form>
    <button disabled={busy} onClick={() => {
      setNotice("");
      setStep(step === "login" ? "register" : "login");
    }}>{step === "login" ? "Create account" : "Back to sign in"}</button>
    <p role="status">{notice}</p>
  </>;
}
