import { Fragment, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Icon } from "./Icons";
import { turn, turned } from "./useCatalog";
import { parts, type Product } from "./catalogDesign";
import { Pending } from "./Pending";
import { LocalTime, Site } from "./Reading";
import s from "./atelier.module.css";
import c from "./studio.module.css";

type Clip = NonNullable<Product["reviewVideo"]>;

/** One panel of a model's page, card or quick view. The browser opens and closes it, and what stands inside keeps its state meanwhile.
    A page can drop its content and bring it back, so the panel finds under its `name` how the reader left it. `label` names the inside where the
    heading alone says too little, `inside` reaches it, and `turned` hears how the panel stands. */
export function Fold({ name, title, count, label = title, look, open, inside, turned:heard, children }: {
  name: string; title: string; count?: string | number; label?: string; look?: string; open?: boolean; inside?: Ref<HTMLElement>; turned?: (open: boolean) => void; children: ReactNode;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  // The browser opens a panel also before the page has started. Such a panel stays as the reader set it.
  useLayoutEffect(() => { const box = panel.current!; turn(name, box.open = turned()[name] ?? box.open); heard?.(box.open); }, []);
  return <details ref={panel} className={c.fold} open={open} onToggle={({ currentTarget }) => { turn(name,currentTarget.open); heard?.(currentTarget.open); }}>
    <summary className={s.lined}><h2>{title}</h2>{!!count && <span>· {count}</span>}<Icon name="down" size={18}/></summary>
    <section ref={inside} tabIndex={-1} className={look} aria-label={label}>{children}</section>
  </details>;
}

function ReviewPlayer({ clip, tr, open, play }: { clip: Clip; tr: boolean; open: boolean; play: (open: boolean) => void }) {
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

/** The texts of a product that stand as they came, and with `whole` a description in parts too. */
const texts = ({ editorial }: Product, tr: boolean, whole: boolean) => editorial?.map(item => {
  // Five short blocks read better in a card than one long paragraph. A text in any other form stays whole.
  const blocks = pieces(item,tr,true);
  return blocks ? whole && <Fragment key={item.digest}>{blocks}</Fragment> :
    <p className={c.reading} key={item.digest}>{item.body}<br /><Origin item={item} tr={tr}/></p>;
}).filter(Boolean) ?? [];

/** The linked opinions of one product. A document appears once, however many topics it covers. */
function documents({ reviews, opinions }: Product) {
  // A copy is not counted, but it keeps its link.
  const listed: { url: string; category: string; source: string; license: string; observedAt: string; summary?: string; posted?: string }[] =
    [...reviews ?? [],...opinions?.flatMap(({ category, references }) => references.map(item => ({ ...item, category }))) ?? []];
  return [...new Map(listed.map(item => [item.url,item])).values()];
}
/** With `expert` the heading above already says that professionals speak. Otherwise listeners do, and a review by a professional is named. */
const Opinions = ({ product, tr, expert = false }: { product: Product; tr: boolean; expert?: boolean }) => <>
  {product.opinions && <Tally groups={product.opinions} tr={tr}/>}
  {documents(product).map(review => <p className={c.opinion} key={review.url}>
    {review.summary && <>{review.summary}<br /></>}
    {/* The first day is the one of the post, the last one of the last check. */}
    {review.category === "expert" && !expert && (tr ? "Uzman incelemesi · " : "Expert review · ")}
    <a href={review.url} rel="noreferrer">{review.source} <Site name={review.license}/></a> · {review.posted && <>{tr ? "Yazıldı: " : "Written: "}<LocalTime day value={review.posted} tr={tr}/> · </>}
    {tr ? "Son kontrol: " : "Last checked: "}<LocalTime day value={review.observedAt} tr={tr}/>
  </p>)}
</>;

/** The panels of the description and the opinions. The description starts open, and a panel without content is left out. */
export function Story({ product, tr }: { product: Product; tr: boolean }) {
  const told = texts(product,tr,true), voices = documents(product), expert = voices.every(voice => voice.category === "expert"), at = product.variant.id;
  return <>
    {!!told.length && <Fold name={at + "/text"} title={tr ? "Açıklama" : "Description"} open>{told}</Fold>}
    {!!voices.length && <Fold name={at + "/opinions"} count={voices.length} title={expert ? tr ? "Uzman incelemeleri" : "Expert reviews" :
      tr ? "Forum yorumları" : "Forum opinions"}><Opinions product={product} tr={tr} expert={expert}/></Fold>}
  </>;
}

/** The opinions in a comparison, which reads model against model and folds nothing. Its descriptions stand part by part elsewhere on the page.
    With `level` a model without opinions keeps its place, as it does for the measurements. */
export function Beside({ product, tr, level }: { product: Product; tr: boolean; level: boolean }) {
  const title = tr ? "Dinleyici görüşleri" : "Listener opinions", some = !!documents(product).length;
  return <>
    {texts(product,tr,false)}
    {(some || level) && <section aria-label={title}><h3>{title}</h3>
      {some ? <Opinions product={product} tr={tr}/> : <p>{tr ? "Görüş yok." : "No opinions."}</p>}</section>}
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

/** The panel of the video review. Pass `watch` where the page cannot host the player. YouTube needs at least 200 by 200 pixels.
    A closed panel would go on playing out of sight, so the player closes with it. */
export function VideoReview({ clip, tr, watch }: { clip: Product["reviewVideo"]; tr: boolean; watch?: string }) {
  const [open, play] = useState(false);
  if (!clip) return null;
  return <Fold name={clip.variantId + "/video"} title={tr ? "Video incelemesi" : "Video review"} turned={on => { if (!on) play(false); }}>
    <p>{clip.channel} · <LocalTime day value={clip.publishedAt} tr={tr}/> · {kinds[clip.method][+!tr]}</p>
    {ties[clip.disclosure] && <p>{ties[clip.disclosure][+!tr]}</p>}
    {watch ? <a className={c.toVideo} href={watch}>{tr ? "Videoyu ürün sayfasında aç" : "Watch on the product page"}</a> : <ReviewPlayer clip={clip} tr={tr} open={open} play={play}/>}
    <p>{tr ? "Kaynak" : "Source"} <a href={"https://www.youtube.com/watch?v=" + clip.videoId} rel="noreferrer">
      {clip.channel} · YouTube</a></p>
  </Fold>;
}
