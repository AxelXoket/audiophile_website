import { useEffect, useRef, useState } from "react";
import { useOutletContext, useParams } from "react-router";
import { LibraryAlert, Masthead, useLibrary } from "./CatalogViews";
import { Icon } from "./Icons";
import { browseUrl, detailUrl } from "./catalogDesign";
import { homeMarket, siteLead, workspaceUrl } from "./journey";
import { Pending, refusals } from "./Pending";
import { useDeparture, useRegistration } from "./Studio";
import s from "./atelier.module.css";
import c from "./studio.module.css";
import { useDrafts } from "./Comments";
import { Artwork, Cylinder } from "./Cylinder";
import { HomeView, useCards } from "./HomeView";
import { features, models, type Model } from "./illustrations";
import u from "./landing.module.css";

// Each guide part names its drawing, so a change in either list cannot put another picture there.
function drawing(key: string) {
  const found = [...models,...features].find(item => item.key === key);
  if (!found) throw new Error("Unknown drawing " + key);
  // Two drawings of one model open the same card.
  return { ...found, cards:found.cards ?? models.find(item => item.source === found.source)?.cards };
}

export default function Home() {
  const initial = useOutletContext<"tr" | "en" | null>();
  const tr = (useParams().lang ?? initial) === "tr";
  const lang = tr ? "tr" : "en";
  const market = homeMarket(lang);
  const [leaving, leave] = useDeparture();
  const open = useRegistration();
  // A guest who signs in to save returns to the page of that model.
  const library = useLibrary(true,id => detailUrl(market,id)), { signedIn:member, count:saved } = library;
  // The quick view opens from the drum or from one drawing of the guide. A save that is refused after it closed is told there, by the name of its model.
  const [shown, show] = useState<{ place: string; model: Model }>(), { current:seen } = useRef(new Map<string, typeof shown>());
  const cards = useCards(market), drafts = useDrafts();
  const opens = (place: string) => (model: Model) => show({ place, model });
  function told(place: string) {
    const ids = [...library.refused.keys()].filter(id => seen.get(id)?.place === place);
    return !shown && !!ids.length && <LibraryAlert library={library} tr={tr} ids={ids} name={ids.map(id => seen.get(id)!.model.name).join(", ")}
      back={button => button.closest("section")!.querySelector("button")!.focus({ preventScroll:true })}/>;
  }
  const filters = useRef<HTMLDetailsElement>(null);
  const catalog = browseUrl(market, {});
  const routes = [
    [workspaceUrl("collection",market)!, tr ? "Koleksiyon" : "Collection",
      tr ? "İlgini çeken modelleri tek yerde sakla." : "Keep your shortlist in one place."],
    [workspaceUrl("research",market)!, tr ? "Derin araştırma" : "Deep research",
      tr ? "Sohbet önizlemesini incele. Araştırma henüz kullanılamıyor." : "Preview the chat. Research is not available yet."]
  ];
  const stories = [
    [drawing("clearmg"), catalog, tr ? "Keşif" : "Discovery", tr ? "Önce ne duyduğuna bak." : "Start with what you hear.",
      tr ? "Bir vokalin yakınlığı, bir bas notasının derinliği. Bir modelin nasıl duyulduğunu açıklamasında oku." :
        "A voice up close. The depth of a bass note. Read how a model sounds in its description.",
      tr ? "Kataloğu keşfet" : "Explore the catalog"],
    [drawing("sky-lcd3"), catalog, tr ? "Karşılaştırma" : "Comparison", tr ? "Farkı yan yana gör." : "Hear the difference on paper.",
      tr ? "Beş modele kadar seçim yap. Açıklamalarını yan yana oku." :
        "Choose up to five models. Read their descriptions side by side.",
      tr ? "Modelleri seç" : "Choose models"],
    [drawing("meze"), routes[0][0], tr ? "Koleksiyon" : "Collection", tr ? "Dinleme listeni oluştur." : "Make a listening list.",
      tr ? "Merak ettiğin kulaklıkları kaydet. Karar verirken kısa listene geri dön." :
        "Save the headphones that catch your ear. Come back to your shortlist when you’re ready.",
      tr ? "Koleksiyonuma git" : "Go to my collection"],
    [drawing("sky-hd660s2"), catalog, tr ? "Görüşler" : "Opinions", tr ? "Dinleyenlere kulak ver." : "Hear from listeners.",
      tr ? "Forumlarda neyin beğenildiğini, neyin eleştirildiğini kaynağıyla oku." :
        "Read what forum listeners praise and criticise, each with its source.",
      tr ? "Bir model seç" : "Pick a model"]
  ] as const;
  // Title, text, link and address. Until the session is known, the words fit a guest and a member.
  // While registration is closed a guest is shown the catalog, which needs no account.
  const invitation = member === false ? !open ? tr ?
      ["Modelleri yan yana incele.","Katalogda özellikleri ve kaynakları karşılaştır.","Kataloğu keşfet",catalog] :
      ["Compare models side by side.","The catalog shows specifications and sources.","Explore the catalog",catalog] : tr ?
      ["İlk seçkini oluştur.","Ücretsiz hesabınla sevdiğin modelleri bir araya getir.","Hesap oluştur","/tr/register"] :
      ["Build your first shortlist.","Save your favourites with a free account.","Create account","/en/register"] :
    saved === 0 ? tr ?
      ["İlk modelini kaydet.","Henüz kayıtlı model yok.","Kataloğu keşfet",catalog] :
      ["Save your first model.","No saved models yet.","Explore the catalog",catalog] :
    saved ? tr ?
      ["Seçkin seni bekliyor.",saved + " model kayıtlı.","Koleksiyonuma git",routes[0][0]] :
      ["Your shortlist is here.",saved + (saved === 1 ? " saved model." : " saved models."),"Go to my collection",routes[0][0]] :
    tr ? ["Beğendiklerini bir arada tut.","Koleksiyon, seçtiğin modelleri tek yerde saklar.","Koleksiyonu aç",routes[0][0]] :
      ["Keep your favourites together.","A collection holds the models you choose.","Open the collection",routes[0][0]];
  const sections = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!window.IntersectionObserver) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        entry.target.removeAttribute("data-wait");
        observer.unobserve(entry.target);
      }
    }, { rootMargin:"0px 0px -5% 0px" });
    for (const section of sections.current!.children) {
      if (section.getBoundingClientRect().top > innerHeight) section.setAttribute("data-wait","");
      observer.observe(section);
    }
    return () => observer.disconnect();
  }, []);
  return <><div className={s.site+" "+u.landing}>
    <Masthead tr={tr} place="home" other={tr ? "/en" : "/tr"} member={member}/>
    <div className={u.paper}>
      <div className={u.scene}>
        <Cylinder tr={tr} held={!!shown} find={cards.find} show={opens("drum")}>{told("drum")}</Cylinder>
        <div className={u.lead}>
          <span className={c.eyebrow+" "+u.kicker}>{tr ? "Bağımsız kulaklık rehberi" : "Independent headphone guide"}</span>
          <h1>{tr ? "Sesini" : "Find your"} <em>{tr ? "bul." : "sound."}
            <svg aria-hidden="true" viewBox="0 0 130 36" fill="none" stroke="currentColor" strokeWidth="1.1">
              {Array.from({length:43},(_,i) => {
                const v = 1 + Math.exp(-(((i-13)/7)**2))*15 + Math.exp(-(((i-28)/6)**2))*8;
                const h = v*(.68+.32*Math.cos(i*1.1));
                return <path key={i} d={"M"+(2+i*3)+" "+(18-h)+"v"+(2*h)}/>;
              })}
            </svg>
          </em></h1>
          <p>{siteLead(tr)}</p>
          <form method="get" action={"/"+lang+"/catalog"} className={c.find+" "+u.search} role="search"
            {...refusals(tr, name => name === "currency" ? tr ? "Üç harfli para birimi yaz, örnek TRY." : "Enter a three-letter currency, such as TRY." :
              tr ? "İki harfli ülke kodu yaz, örnek TR." : "Enter a two-letter country code, such as TR.")}
            onSubmit={event => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              const value = (key:string) => String(fields.get(key) ?? "").trim();
              leave();
              location.assign(browseUrl(market, { q:value("q") || undefined, market:value("market").toUpperCase(),
                shipTo:value("shipTo").toUpperCase(), currency:value("currency").toUpperCase() }));
            }}>
            <label className={s.field}><Icon name="search"/><input type="search" maxLength={100} name="q"
              aria-label={tr ? "Model ara" : "Search models"}
              placeholder={tr ? "Marka veya model" : "Brand or model"}/></label>
            <button type="submit" className={u.submit+" "+s.tune} aria-label={tr ? "Kataloğu aç" : "Open catalog"}><Icon name="arrow" size={24}/></button>
            <details ref={filters} className={c.market}>
              <summary>{tr ? "Pazar ve teslimat" : "Market and delivery"}</summary>
              <div>{(["market","shipTo","currency"] as const).map((key,i) =>
                <label key={key}>{(tr ? ["Pazar","Teslimat ülkesi","Para birimi"] : ["Market","Delivery country","Currency"])[i]}
                  <input name={key} defaultValue={market[key]} required onInvalid={() => { filters.current!.open = true; }}
                    maxLength={i === 2 ? 3 : 2} pattern={i === 2 ? "[a-zA-Z]{3}" : "[a-zA-Z]{2}"}/>
                </label>)}</div>
            </details>
          </form>
          {leaving && <Pending tr={tr} compact/>}
          <div className={c.discover+" "+u.browse}>
            <a href={catalog}>{tr ? "Tüm modeller" : "All models"}<Icon name="expand" size={14}/></a>
            <a href={browseUrl(market,{form:["over-ear"]})}>{tr ? "Kulak çevreleyen" : "Over-ear"}</a>
            <a href={browseUrl(market,{form:["in-ear"]})}>{tr ? "Kulak içi" : "In-ear"}</a>
          </div>
        </div>
      </div>
      <a className={u.below} href="#guide"><span aria-hidden="true">↓</span>{tr ? "Rehberi tanı" : "Inside the guide"}</a>
    </div>
    <div id="guide" ref={sections} className={u.stories}>
      {stories.map(([model,href,subject,title,body,link],i) =>
        <section key={model.key} className={u.story}>
          <Artwork model={model} tr={tr} open={() => opens(subject)(model)}/>
          <div>
            <span className={c.eyebrow}>0{i+1} / {subject}</span>
            <h2>{title}</h2>
            <p>{body}</p>
            <a href={href}>{link}<Icon name="arrow"/></a>
            {told(subject)}
          </div>
        </section>)}
    </div>
    <div className={u.join}><div className={s.wrap}>
      <div><h2>{invitation[0]}</h2><p>{invitation[1]}</p></div>
      <a className={s.tune} href={invitation[3]}>{invitation[2]}<Icon name="arrow"/></a>
    </div></div>
    <div className={s.wrap}>
      <div className={c.paths}>{routes.map(([href,title,body],i) =>
        <a key={href} href={href}><span className={c.index} lang={i ? "en" : undefined}>0{i+1} · {i ? "Premium" : tr ? "Ücretsiz" : "Free"}</span>
          <h2>{title}<Icon name="arrow"/></h2><p>{body}</p><i className={s.glow}/><i className={s.rim}/></a>)}</div>
      <footer className={c.tail}><a href={"/"+lang+"/account"}>{tr ? "Hesabım" : "Account"}</a>
        <a href={"/"+lang+"/premium"}>Premium</a>
        <a href={"/"+lang+"/assistant"}>{tr ? "Asistan önizlemesi" : "Assistant preview"}</a>
        <a href={"/"+lang+"/privacy"}>{tr ? "Verilerim" : "Privacy"}</a></footer>
    </div>
  </div>{shown && <HomeView model={shown.model} cards={cards} page={market} library={library} drafts={drafts}
    close={() => show(undefined)} stands={id => { seen.set(id,shown); }}/>}</>;
}
