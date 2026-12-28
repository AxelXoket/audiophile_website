import { useRef, useState, type ComponentProps, type FormEvent } from "react";
import { Signal } from "./Signal";
import c from "./studio.module.css";

/** The wait a server asked for, in words. */
export function retryIn(seconds: number, tr: boolean) {
  const minutes = Math.ceil(seconds / 60);
  return seconds < 90 ? tr ? seconds + " saniye sonra dene." : "Retry in " + seconds + (seconds === 1 ? " second." : " seconds.") :
    tr ? minutes + " dakika sonra dene." : "Retry in " + minutes + " minutes.";
}

/** The one name of a button that tries the same thing again. */
export const retryName = (tr: boolean) => tr ? "Yeniden dene" : "Retry";

/** A form's field refusals in the page's language. The browser would word them in its own. */
export function refusals(tr: boolean, hint: (name: string, why: ValidityState) => string | undefined = () => undefined) {
  return {
    onInvalid(event: FormEvent<HTMLFormElement>) {
      const field = event.target as HTMLInputElement;
      // A number field holds no value while its text is no number. That text is there, so it is not asked for again.
      field.setCustomValidity(field.validity.valueMissing && !field.validity.badInput ? tr ? "Bu alanı doldur." : "Fill in this field." :
        hint(field.name, field.validity) ?? (tr ? "Bu değer geçersiz." : "This value is not valid."));
    },
    // The next submit judges the new value afresh.
    onInput(event: FormEvent<HTMLFormElement>) { (event.target as HTMLInputElement).setCustomValidity(""); }
  };
}

/** The word for a wait. */
const wait = (tr: boolean) => tr ? "Yükleniyor" : "Loading";

/** A button that tells its own wait. `sending` names the button whose request runs. That one shows the wave where its words were, so nothing
 * on the page moves. It is not disabled meanwhile, so it keeps the focus, and whoever handles its press refuses a second one. The others are
 * shut. A key that is held down presses once. The line beside it is only heard. */
export function Send({ tr, own, sending, disabled, children, ...button }: { tr: boolean; own: string; sending?: string } & ComponentProps<"button">) {
  const working = sending === own;
  return <>
    <button onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }} {...button} disabled={!working && (!!sending || disabled)} aria-busy={working || undefined}>{children}{working && <Signal/>}</button>
    <span className={c.heard} aria-live="polite">{working && wait(tr)}</span>
  </>;
}

/** What a page is busy with: each thing that a request reads or changes, under the button that asked for it. Only the buttons of that thing
 * wait. "read" stands for a page that asks by itself. Everything waits for the way out. The way out waits for the confirmation of an
 * authenticator, whose recovery codes are shown only once. */
export function useBusy(tr: boolean) {
  const [busy, show] = useState<Readonly<Record<string,{ own: string }>>>({});
  // A second press can come before the first one is drawn.
  const now = useRef(busy), put = (next: typeof busy) => show(now.current = next);
  return {
    leaving:!!busy.exit, reading:Object.values(busy).some(one => one.own === "read"),
    send:(thing: string, own: string) => ({ tr, own, sending:busy[thing]?.own, disabled:thing === "exit" ? busy.factor?.own === "confirm" : !!busy.exit }),
    /** Whether a press on this thing still waits. A read behind the page then stands back. The first read of the page is no press. */
    runs:(thing: string) => (now.current[thing]?.own ?? "read") !== "read",
    /** Another sign-in, or a return to the page, starts without waits. A request that still runs clears nothing that began after it. */
    clear:() => put({}),
    async hold(thing: string, own: string, work: () => Promise<void>) {
      if (now.current[thing]) return;
      const mine = { own };
      put({ ...now.current, [thing]:mine });
      try { await work(); }
      finally {
        const { [thing]:last, ...rest } = now.current;
        if (last === mine) put(rest);
      }
    }
  };
}

/** A pressed button is about to go, and with it the focus that stands on it. The first control of its row takes the focus or, when the whole
 * row goes, that of the row that follows. After the last row it is the first control of the block. */
export function passFocus(button: HTMLElement, alone = false) {
  const row = button.closest("li");
  if (!row || !(alone ? button : row).contains(document.activeElement)) return;
  const next = alone ? row : row.nextElementSibling ?? row.previousElementSibling ?? row.closest("div");
  next?.querySelector<HTMLElement>("a,button:enabled")?.focus();
}

export function Pending({ tr, compact = false, label }: { tr: boolean; compact?: boolean; label?: string }) {
  return <span className={compact ? c.pulse : c.wait} data-loading={compact ? undefined : ""} role="status" aria-live="polite">
    <Signal/><span>{label ?? wait(tr)}</span>
  </span>;
}
