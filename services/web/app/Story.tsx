import { Fragment, useState } from "react";
import { parts, type Product } from "./catalogDesign";
import { Pending } from "./Pending";
import { LocalTime, Site } from "./Reading";
import c from "./studio.module.css";

type Clip = NonNullable<Product["reviewVideo"]>;

function ReviewPlayer({ clip, tr }: { clip: Clip; tr: boolean }) {
  const [open, play] = useState(false);
  const [ready, setReady] = useState(false);
  return <>
    <p>{tr ? "Oynatıcıyı açınca tarayıcın YouTube’a bağlanır." : "Opening the player connects your browser to YouTube."}</p>
    <button type="button" aria-expanded={open} onClick={() => { setReady(false); play(!open); }}>
      {open ? tr ? "Oynatıcıyı kapat" : "Close player" : tr ? "Videoyu aç" : "Open video review"}
    </button>
    {open && !ready && <Pending tr={tr} compact/>}
    {open && <iframe onLoad={() => setReady(true)} title={tr ? clip.channel + " incelemesi" : "Review by " + clip.channel} width="100%" height="270"
      src={"https://www.youtube-nocookie.com/embed/" + clip.videoId}
      referrerPolicy="strict-origin-when-cross-origin" allow="encrypted-media; picture-in-picture" allowFullScreen />}
    {open && <p>{tr ? "Video açılmazsa aşağıdaki bağlantıyı dene." : "If playback fails, try the source below."}</p>}
  </>;
}

const topics: Record<string, [string, string]> = {
  bass:["Bas","Bass"], vocals:["Vokal","Vocals"], treble:["Tiz","Treble"], soundstage:["Sahne genişliği","Soundstage"],
  comfort:["Konfor","Comfort"], isolation:["Yalıtım","Isolation"], leakage:["Ses sızıntısı","Sound leakage"],
  durability:["Dayanıklılık","Durability"], firmware:["Yazılım","Firmware"], fit:["Oturuş","Fit"], issue:["Sorun","Issue"],
  tone:["Genel ton","Overall tone"]
};
const settings: Record<string, [string, string]> = {
  commute:["yolda","commuting"], studio:["stüdyoda","in the studio"], office:["ofiste","at the office"], home:["evde","at home"],
  exercise:["sporda","exercising"], glasses:["gözlükle","with glasses"], "foam-tips":["köpük uçla","with foam tips"],
  "silicone-tips":["silikon uçla","with silicone tips"], "stock-pads":["kendi pediyle","with stock pads"],
  "replacement-pads":["farklı pedle","with other pads"], "long-term":["uzun kullanımda","long term"]
};

/** One line per topic: the counts, never a score. */
function Tally({ groups, tr }: { groups: NonNullable<Product["opinions"]>; tr: boolean }) {
  const word = (list: typeof topics, key: string) => list[key]?.[+!tr] ?? key;
  return <ul className={c.tally}>{groups.map(group => <li key={[group.category,group.topic,group.setting].join()}>
    <strong>{word(topics,group.topic)}</strong>{group.setting !== "unspecified" && " " + word(settings,group.setting)}
    {" · "}{([[group.positive,"olumlu","positive"],[group.mixed,"karma","mixed"],[group.negative,"olumsuz","negative"]] as const)
      .filter(([count]) => count).map(([count,...label]) => count + " " + label[+!tr]).join(", ")}
    {" · "}{group.category === "expert" ? tr ? "uzman" : "expert" : tr ? "topluluk" : "community"}
  </li>)}</ul>;
}

type Text = NonNullable<Product["editorial"]>[number];
// A description is a summary of my own, so its link names the page with the technical data and not an author. An excerpt has one.
const Origin = ({ item, tr }: { item: Text; tr: boolean }) => <>
  {item.kind === "description" ? tr ? "Özetimiz. Teknik veri:" : "Our summary. Technical data:" : tr ? "Kaynak" : "Source"}{" "}
  <a href={item.url} rel="noreferrer">{item.source} <Site name={item.license}/></a></>;

/** A description in five named parts, one paragraph each, and the line of its source: six pieces. Any other text has none.
    With `joined` the parts that say the same share one paragraph under their names. */
function pieces(item: Text, tr: boolean, joined = false) {
  const told = item.kind === "description" ? parts(item.body,item.lang) : undefined;
  const same = (words: string) => told!.filter(part => part[1] === words).map(([name]) => name);
  const rows = joined ? told?.filter(([name,words]) => same(words)[0] === name).map(([,words]) => [same(words).join(" · "),words] as const) : told;
  return rows?.map(([name,words]) => <p className={c.reading} key={name}><strong>{name}</strong><br />{words}</p>)
    .concat(<p className={c.reading} key="origin"><Origin item={item} tr={tr}/></p>);
}

/** The six pieces of a product's description, for a comparison that sets each part beside the same part of the other models. */
export const summary = ({ editorial }: Product, tr: boolean) => editorial?.map(item => pieces(item,tr)).find(Boolean);

/** The description and the linked opinions of one product. A document appears once, however many topics it covers.
    With `apart` a description in parts stands elsewhere on the page. */
export function Story({ product: { editorial, reviews, opinions }, tr, apart = false }: { product: Product; tr: boolean; apart?: boolean }) {
  // A copy is not counted, but it keeps its link.
  const listed: { url: string; category: string; source: string; license: string; observedAt: string; summary?: string; posted?: string }[] =
    [...reviews ?? [],...opinions?.flatMap(({ category, references }) => references.map(item => ({ ...item, category }))) ?? []];
  const documents = [...new Map(listed.map(item => [item.url,item])).values()], title = tr ? "Dinleyici görüşleri" : "Listener opinions";
  return <>
    {editorial?.map(item => {
      // Five short blocks read better in a card than one long paragraph. A text in any other form stays whole.
      const blocks = pieces(item,tr,true);
      return blocks ? !apart && <Fragment key={item.digest}>{blocks}</Fragment> :
        <p className={c.reading} key={item.digest}>{item.body}<br /><Origin item={item} tr={tr}/></p>;
    })}
    {/* A comparison keeps the place of a model without opinions, as it does for the measurements. */}
    {apart && !documents.length && <section aria-label={title}><h3>{title}</h3><p>{tr ? "Görüş yok." : "No opinions."}</p></section>}
    {!!documents.length && <section aria-label={title}>
      <h3>{title}</h3>
      {opinions && <Tally groups={opinions} tr={tr}/>}
      {documents.map(review => <p className={c.opinion} key={review.url}>
        {review.summary && <>{review.summary}<br /></>}
        {/* The heading says that listeners speak here, so only a review by a professional is named. The first day is the one of the post, the last one of the last check. */}
        {review.category === "expert" && (tr ? "Uzman incelemesi · " : "Expert review · ")}
        <a href={review.url} rel="noreferrer">{review.source} <Site name={review.license}/></a> · {review.posted && <>{tr ? "Yazıldı: " : "Written: "}<LocalTime day value={review.posted} tr={tr}/> · </>}
        {tr ? "Son kontrol: " : "Last checked: "}<LocalTime day value={review.observedAt} tr={tr}/>
      </p>)}
    </section>}
  </>;
}

// Whether a video measures or listens, in the words of a reader. The language of the video and the end of its approval stay off the screen.
const kinds: Record<string, [string, string]> = {
  listening:["Dinleme izlenimi","Listening impressions"], measurement:["Ölçüme dayalı","Based on measurements"], comparison:["Karşılaştırma","Comparison"]
};
// How the maker of a video stands to the product, in the words of a reader. An independent review needs no line.
const ties: Record<string, [string, string]> = {
  sponsored:["Sponsorlu","Sponsored"], affiliate:["Satış ortaklığı var","Affiliate links"],
  sample:["Ürünü üretici ya da satıcı verdi","Product supplied by the maker or a seller"], unknown:["Kanalın üreticiyle ilişkisi bilinmiyor","The channel's ties to the maker are unknown"]
};

/** Pass `watch` where the page cannot host the player, and `silent` for a model that nobody described. YouTube needs at least 200 by 200 pixels. */
export function VideoReview({ clip, tr, watch, silent }: { clip: Product["reviewVideo"]; tr: boolean; watch?: string; silent: boolean }) {
  if (!clip) return silent ? null : <p>{tr ? "Doğrulanmış video incelemesi yok." : "No verified video review available."}</p>;
  return <section aria-label={tr ? "Video incelemesi" : "Video review"}>
    <h3>{tr ? "Video incelemesi" : "Video review"}</h3>
    <p>{clip.channel} · <LocalTime day value={clip.publishedAt} tr={tr}/> · {kinds[clip.method][+!tr]}</p>
    {ties[clip.disclosure] && <p>{ties[clip.disclosure][+!tr]}</p>}
    {watch ? <a className={c.toVideo} href={watch}>{tr ? "Videoyu ürün sayfasında aç" : "Watch on the product page"}</a> : <ReviewPlayer clip={clip} tr={tr}/>}
    <p>{tr ? "Kaynak" : "Source"} <a href={"https://www.youtube.com/watch?v=" + clip.videoId} rel="noreferrer">
      {clip.channel} · YouTube</a></p>
  </section>;
}
