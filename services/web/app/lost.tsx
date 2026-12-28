import { useEffect } from "react";
import { data, isRouteErrorResponse, Outlet, useOutletContext, useRouteError, type LoaderFunctionArgs } from "react-router";
import { Masthead } from "./CatalogViews";
import { browseUrl } from "./catalogDesign";
import { homeMarket } from "./journey";
import { retryName } from "./Pending";
import { useMember } from "./Studio";
import s from "./atelier.module.css";

// Only a known language has pages. Any other first word, and any address no route knows, answers 404.
export function loader({ params }: LoaderFunctionArgs) {
  if (params.lang === "tr" || params.lang === "en") return null;
  throw data(null, { status: 404 });
}

/** The words for an address without a page and, with `broken`, for a page that failed to draw. */
export function Stray({ tr, broken = false }: { tr: boolean; broken?: boolean }) {
  return <div className={s.empty}>
    <h1>{broken ? tr ? "Sayfa açılamadı" : "This page could not open" : tr ? "Sayfa bulunamadı" : "Page not found"}</h1>
    <p role={broken ? "alert" : undefined}>{broken ? tr ? "Bir hata oluştu. Yeniden dene." : "Something went wrong. Try again." :
      tr ? "Bu adreste sayfa yok." : "There is no page at this address."}</p>
    <div className={s.ways}>
      {broken && <button className={s.primary} onClick={() => location.reload()}>{retryName(tr)}</button>}
      <a className={broken ? undefined : s.primary} href={tr ? "/tr" : "/en"}>{tr ? "Ana sayfaya dön" : "Back to home"}</a>
      {!broken && <a href={browseUrl(homeMarket(tr ? "tr" : "en"),{})}>{tr ? "Kataloğa git" : "Open the catalog"}</a>}
    </div>
  </div>;
}

/** The page that stands in for one that failed to draw. */
export function Broken({ tr }: { tr: boolean }) {
  // The header that kept the theme left with the failed page.
  useEffect(() => {
    try {
      const theme = localStorage.getItem("catalog.theme");
      if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
    } catch { /* Per document. */ }
  }, []);
  // A page that failed to draw is not for search, whatever its address says. The mark moves to the head by itself.
  return <div className={s.site}><meta name="robots" content="noindex"/><Stray tr={tr} broken/></div>;
}

/** Pages under a known language pass through. */
export default function Languages() {
  return <Outlet context={useOutletContext()}/>;
}

// A missing page keeps the header. Any other failure gets the page for a failed one.
export function ErrorBoundary() {
  const error = useRouteError(), tr = useOutletContext<string>() === "tr";
  const { member } = useMember(0);
  if (!isRouteErrorResponse(error) || error.status !== 404) return <Broken tr={tr}/>;
  return <div className={s.site}>
    <Masthead tr={tr} place="elsewhere" other={tr ? "/en" : "/tr"} member={member}/>
    <Stray tr={tr}/>
  </div>;
}
