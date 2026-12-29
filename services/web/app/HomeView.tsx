import { useEffect, useRef, useState } from "react";
import { catalog, type Page } from "./catalog";
import { detailUrl, findCard } from "./catalogDesign";
import { LibraryAlert, Modal, QuickView, Saved, Shared, type useLibrary } from "./CatalogViews";
import type { useDrafts } from "./Comments";
import { Icon } from "./Icons";
import type { Model } from "./illustrations";
import { retryName } from "./Pending";
import s from "./atelier.module.css";
import u from "./landing.module.css";

export type Card = { id: string; href: string } | "absent" | "failed";
export type Cards = ReturnType<typeof useCards>;

/** Asks the catalog for the card of a drawing, for the whole home page. A card that was found is kept until its product is gone. Any other answer is asked for again. */
export function useCards(page: Page) {
  const { current:known } = useRef(new Map<string, Promise<Card>>());
  const forget = (model: Model) => { known.delete(model.key); };
  return { forget, find(model: Model): Promise<Card> {
    const before = known.get(model.key);
    if (before) return before;
    const answer = (async () => await findCard(catalog(location.origin), page, model) ?? "absent" as const)().catch(() => "failed" as const);
    known.set(model.key, answer);
    void answer.then(card => { if (typeof card === "string") forget(model); });
    return answer;
  } };
}

const Maker = ({ model, tr }: { model: Model; tr: boolean }) => <a href={model.source} rel="noreferrer">{tr ? "Üretici sayfası" : "Manufacturer page"}</a>;

/** Why a drawing has no card to show, with the way on. */
export function Missing({ card, model, tr, retry }: { card: "absent" | "failed"; model: Model; tr: boolean; retry: () => void }) {
  return card === "absent" ? <><span>{tr ? "Katalogda henüz yok." : "Not in the catalog yet."}</span>
    <Maker model={model} tr={tr}/></> :
    <><span>{tr ? "Kataloğa ulaşılamadı." : "Catalog unavailable."}</span>
      <button type="button" onClick={retry}>{retryName(tr)}</button></>;
}

/** The quick view of the catalog, opened over the home page for one drawing. It also leads to the card of that model in the catalog.
 * The page keeps the drafts of its comments and the collection, so a save goes on when the window closes. `stands` hears each product that is shown here. */
export function HomeView({ model, cards, page, library, drafts, close, stands }: {
  model: Model; cards: Cards; page: Page; library: ReturnType<typeof useLibrary>; drafts: ReturnType<typeof useDrafts>; close: () => void; stands: (id: string) => void;
}) {
  const tr = page.lang === "tr";
  const [card, show] = useState<Card>(), [before] = useState(library.failed);
  const found = typeof card === "object" ? card : undefined;
  function put(next: Card) { show(next); if (typeof next === "object") stands(next.id); }
  const look = () => void cards.find(model).then(put);
  useEffect(look, []);
  /** The product has left the catalog. Another one of the same drawing may stand there by now. Until then this one is asked for again. */
  function missed() {
    cards.forget(model);
    void cards.find(model).then(next => { if (typeof next === "object" && next.id !== found?.id) put(next); });
  }
  // No list stands beside this window, so there is no snapshot to follow. The product keeps its own deadline.
  return <Shared value={{ library, drafts, snapshot:"" }}><div className={s.site + " " + u.over}><Modal title={model.name} tr={tr} close={close}>
    <div className={s.viewer} tabIndex={-1} role="region" aria-label={tr ? "Hızlı inceleme" : "Quick view"}>
      {typeof card === "string" ? <div><div className={s.empty} role="alert">
        <Missing card={card} model={model} tr={tr} retry={() => { show(undefined); look(); }}/></div></div> :
        <QuickView id={found?.id} query={page} href={found ? detailUrl(page, found.id) : ""}
          notice={(library.offline || found && library.refused.includes(found.id)) && <LibraryAlert library={library} tr={tr} near={library.failed !== before} ids={found && [found.id]}/>}
          beyond={<Maker model={model} tr={tr}/>} missed={missed}>
          {found && <><Saved id={found.id} name={model.model} query={page}/>
            <a className={s.raised} href={found.href}>{tr ? "Katalogda göster" : "Show in catalog"}<Icon name="arrow" size={17}/></a></>}
        </QuickView>}
    </div>
  </Modal></div></Shared>;
}
