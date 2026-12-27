import type { FormEvent } from "react";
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

export function Pending({ tr, compact = false, label }: { tr: boolean; compact?: boolean; label?: string }) {
  return <span className={compact ? c.pulse : c.wait} data-loading={compact ? undefined : ""} role="status" aria-live="polite">
    <Signal/><span>{label ?? (tr ? "Yükleniyor" : "Loading")}</span>
  </span>;
}
