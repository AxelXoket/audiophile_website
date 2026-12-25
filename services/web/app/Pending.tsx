import { Signal } from "./Signal";
import c from "./studio.module.css";

export function Pending({ tr, compact = false, label }: { tr: boolean; compact?: boolean; label?: string }) {
  return <span className={compact ? c.pulse : c.wait} role="status" aria-live="polite">
    <Signal/><span>{label ?? (tr ? "Yükleniyor" : "Loading")}</span>
  </span>;
}
