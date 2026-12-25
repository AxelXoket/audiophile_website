import { useEffect, useRef, useState } from "react";
import { Pending } from "./Pending";

export type Challenge = { action: string; siteKey: string };
type Widget = {
  render: (element: HTMLElement, settings: {
    sitekey: string; action: string; size: "flexible"; language: "tr" | "en"; callback: (token: string) => void;
    "expired-callback": () => void; "error-callback": () => void;
  }) => string;
  remove: (id: string) => void;
};

let loading: Promise<Widget> | undefined;
// A widget can leave script state behind after removal.
let attempted = false;
export const usedChallenge = () => attempted;
function provider() {
  attempted = true;
  if (!loading) {
    loading = new Promise<Widget>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.referrerPolicy = "no-referrer";
      script.onload = () => {
        const api = (window as Window & { turnstile?: Widget }).turnstile;
        if (api) resolve(api);
        else reject();
      };
      script.onerror = () => reject();
      document.head.append(script);
    });
    loading.catch(() => { loading = undefined; });
  }
  return loading;
}

export function HumanCheck({ request, accept, tr }: {tr: boolean; request: Challenge; accept: (token: string) => void}) {
  const element = useRef<HTMLDivElement>(null);
  // An expired check keeps its widget, which can ask again. A failed one has nothing to press, so it offers another try.
  const [state, setState] = useState<"waiting" | "open" | "expired" | "failed">("waiting");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setState("waiting");
    let remove: (() => void) | undefined;
    function error() { if (active) { accept(""); setState("failed"); } }
    void provider().then(api => {
      if (!active || !element.current) return;
      const id = api.render(element.current, {
        action: request.action, sitekey: request.siteKey, size: "flexible", language: tr ? "tr" : "en",
        callback: token => {
          if (!active) return;
          if (typeof token !== "string" || !token.trim() || token.length > 2048) return error();
          setState("open");
          accept(token);
        },
        "expired-callback": () => { if (active) { accept(""); setState("expired"); } },
        "error-callback": error
      });
      setState(now => now === "waiting" ? "open" : now);
      remove = () => api.remove(id);
    }).catch(error);
    return () => { active = false; remove?.(); };
  }, [request, accept, tr, attempt]);
  return <>{state === "waiting" && <Pending tr={tr} compact/>}<div ref={element} />
    {state === "expired" && <p role="alert">{tr ? "Doğrulamanın süresi doldu. Yeniden doğrula." : "Verification expired. Verify again."}</p>}
    {state === "failed" && <div role="alert"><p>{tr ? "Doğrulama açılamadı." : "Verification unavailable."}</p>
      <button type="button" onClick={() => retry(n => n + 1)}>{tr ? "Tekrar dene" : "Try again"}</button></div>}</>;
}
