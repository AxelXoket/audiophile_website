import { Fragment, useEffect, useState } from "react";
import { catalog, displayTime, secureLink, type Page } from "./catalog";
import { Pending } from "./Pending";
import { told, watchDisplay } from "./display";
import { describe, detailUrl, label, money } from "./catalogDesign";
import { publicId } from "./journey";
import type { components } from "./accounts.generated";
import c from "./studio.module.css";

/** The name of a site. It stays on one line where it fits, and a narrower column breaks it after a dot and not inside a word. */
export const Site = ({ name }: { name: string }) => <span className={c.host}>{name.split(/(?<=\.)/).map((part, i) =>
  <Fragment key={i}>{i > 0 && <wbr/>}{part}</Fragment>)}</span>;

type Evidence = components["schemas"]["CurrentEvidence"];
type Target = { market: string; shipTo: string; currency: string };

type Model = { id: string; page: Page; target?: Target; resolve?: boolean; gone?: boolean };

/** What a page says about a model by its code. Without a title the catalog did not give the name. */
type Name = { title: string | null; about?: string; form?: string };
/** The models whose names this page shows, one shelf for each market and language. */
const shelves = new Map<string, ReturnType<typeof openShelf>>();

/** One clock keeps all names of a shelf. The short question goes out for one model alone: its tag names the state of the whole catalog, and a
 * name changes only with that state. */
function openShelf(page: Page, close: () => void) {
  const tellers = new Map<string, Set<(name?: Name) => void>>();
  let names: Record<string, Name & { until: number }> = {}, asking = false, watch: ReturnType<typeof watchDisplay<Awaited<ReturnType<typeof read>>>> | undefined;
  const tell = (code: string) => { for (const one of tellers.get(code) ?? []) one(names[code]); };
  async function read(signal: AbortSignal) {
    const reader = catalog(location.origin), last = names, start = performance.now(), tr = page.lang === "tr";
    let lost = false;
    // A round that was cut short leaves names behind. One whose time is over goes at once, and so does one that nobody shows.
    names = Object.fromEntries(Object.entries(last).filter(([code,name]) => tellers.has(code) && name.until > start));
    for (const code of Object.keys(last)) if (!names[code]) tell(code);
    async function look(code: string) {
      try {
        const row = await reader.product(page, code, signal), { brand, model, form } = row.data!.variant;
        const weight = row.data!.fields?.find(field => field.value.kind === "weight");
        // What kind of headphone it is, and its weight when the catalog knows it.
        const about = [label("form", form, tr), weight && describe(weight, tr, form)?.value].filter(Boolean).join(" · ");
        return { title:brand + " " + model, about, form, until:start + displayTime(row) };
      } catch (error) {
        signal.throwIfAborted();
        // A lost answer takes no name away before its time, and it is asked for again.
        const known = names[code], gone = told(error);
        lost ||= !gone;
        return known?.title && known.until > performance.now() && !gone ? known : { title:null, until:Infinity };
      }
    }
    const rows = await Promise.all([...tellers.keys()].map(async code => {
      const name = await look(code);
      // A slow answer holds back no other name.
      if (names[code]?.title !== name.title) { names[code] = name; tell(code); }
      return [code, name] as const;
    }));
    names = Object.fromEntries(rows);
    // A model that left the catalog has no tag. One of the others speaks for all.
    return { names, asked:lost ? [] : reader.asked.filter(one => one.tag).slice(0,1), remaining:Math.min(300_000, ...rows.map(([,name]) => name.until - start)) };
  }
  /** Reads the names that are not known yet, once for all models that join in one step. */
  function ask() {
    if (asking) return;
    asking = true;
    queueMicrotask(() => {
      asking = false;
      if (!tellers.size) return;
      // No short question tells a name that nobody has read. The names on the page stay meanwhile.
      if (watch) watch.again(false,{ names, asked:[], remaining:0 });
      else watch = watchDisplay(read, shown => { if (!shown) names = {}; for (const code of tellers.keys()) tell(code); });
    });
  }
  return (code: string, one: (name?: Name) => void) => {
    const known = tellers.get(code), all = known ?? new Set();
    tellers.set(code, all.add(one));
    // A name that another row waits for is on its way.
    if (names[code]) one(names[code]); else if (!known) ask();
    return () => {
      if (all.delete(one) && !all.size) tellers.delete(code);
      if (!tellers.size) { watch?.(); watch = undefined; close(); }
    };
  };
}

function useModel({ id, page, target, resolve = false }: Model) {
  const code = publicId(id);
  const { market, shipTo, currency } = target ?? page;
  const { lang } = page;
  const key = JSON.stringify([code,market,shipTo,currency,lang]);
  const [record, setRecord] = useState<{ key: string; name?: Name }>();
  useEffect(() => {
    if (!code || !resolve) return;
    const place = JSON.stringify([market,shipTo,currency,lang]);
    if (!shelves.has(place)) shelves.set(place, openShelf({ market, shipTo, currency, lang }, () => shelves.delete(place)));
    return shelves.get(place)!(code, name => setRecord(last => last?.key === key && last.name === name ? last : { key, name }));
  }, [code, resolve, market, shipTo, currency, lang, key]);
  const href = code && detailUrl({ lang, market, shipTo, currency }, code);
  const known = resolve && code && record?.key === key ? record.name : undefined;
  return { href, title:known?.title, about:known?.about, form:known?.form };
}

/** Said after the code of a model whose name the catalog did not give. Plain words, so the two stay in one line of their row. */
const unread = (tr: boolean) => tr ? " Okunamadı" : " Could not be read";

/** `about` adds one line on what the model is, once the catalog has answered. */
export function ProductLink(props: Model & { about?: boolean }) {
  return <ModelLink {...props} read={useModel({ ...props, resolve:props.resolve && !props.gone })}/>;
}

function ModelLink({ read:{ href, title, about }, ...props }: Model & { about?: boolean; read: ReturnType<typeof useModel> }) {
  const tr = props.page.lang === "tr";
  // A model that left the catalog has no page and no name to read. Its code is all that is left of it.
  if (props.gone) return <span data-gone>{props.id} <small>{tr ? "Artık katalogda yok" : "No longer in the catalog"}</small></span>;
  if (!href) return <span>{props.id}</span>;
  // A code is not a name to read. Until the catalog answers, the link says that it is reading.
  if (props.resolve && title === undefined) return <a href={href} aria-busy="true">{tr ? "Model okunuyor" : "Reading the model"}</a>;
  const link = <a href={href}>{title ?? (title === null ? props.id + unread(tr) : props.id)}</a>;
  return props.about && about ? <>{link} <small data-about>{about}</small></> : link;
}

export function SelectedModel({id,page}: Pick<Model,"page" | "id">) {
  const { title } = useModel({id,page,resolve:true}), tr = page.lang === "tr";
  if (title===undefined) return <Pending tr={tr} compact/>;
  return <span data-model={id}>{title ?? id + unread(tr)}</span>;
}

function formatTimes(tr:boolean, day:boolean, timeZone?:string) {
  return new Intl.DateTimeFormat(tr ? "tr-TR" : "en-GB", {
    day:"numeric", month:"short", year:"numeric", timeZone,
    ...(!day && { hour:"2-digit", minute:"2-digit", hourCycle:"h23", timeZoneName:"shortOffset" })
  });
}

const clocks = [false,true].map(tr => [false,true].map(day => ({ fallback:formatTimes(tr,day,"UTC"), local:formatTimes(tr,day) })));

// A record that knows only its day arrives as a bare day or as midnight UTC. It has no hour to show, and it is the same day in every zone.
const dayOnly = /^[\d-]{10}$|T00:00(:00(\.0+)?)?(Z|\+00:00)$/;

/** With `day` the hour is left out. The full time stays in the title. */
export function LocalTime({ value,tr,day = false }: { value:string; tr:boolean; day?:boolean }) {
  // The first render is identical on the server and the client.
  const [local,setLocal] = useState(false);
  useEffect(() => setLocal(true), []);
  const bare = dayOnly.test(value), zone = clocks[+tr][+(day || bare)];
  return <time dateTime={value} title={value}>{(local && !bare ? zone.local : zone.fallback).format(new Date(value))}</time>;
}

function Sources({ list,tr }: { tr:boolean; list: {source:string; url:string; observedAt:string; expiresAt:string; license?:string}[] }) {
  return <small>{list.map((item, i) => secureLink(item.url) &&
    <a key={i} href={item.url} rel="noreferrer">{item.source} · <LocalTime value={item.observedAt} tr={tr}/> {item.license}</a>)}</small>;
}

export function Reading({ evidence, page }: { evidence: Evidence; page: Page }) {
  return <>{evidence.items.map(item => "variantId" in item && <Report key={item.variantId} item={item} page={page}/>)}</>;
}

function Report({ item, page }: { item: Extract<Evidence["items"][number],{ variantId: string }>; page: Page }) {
  const tr = page.lang === "tr", { variantId, offer, facts, opinions, measurements, issueGroups } = item;
  const model = { id:variantId, page, target:offer?.destination, resolve:true }, read = useModel(model);
  return <article className={c.report}>
    <h3><ModelLink {...model} read={read}/></h3>
    {offer ? <p>{money(offer.total,offer.destination.currency,tr)} · {label("condition", offer.condition ?? "unknown", tr)} · <LocalTime value={offer.observedAt} tr={tr}/>
      {" "}{offer.url ? <a href={offer.url} rel="noreferrer">{offer.source}</a> : offer.source}</p> :
      <p>{tr ? "Uygun güncel teklif yok." : "No eligible current offer."}</p>}
    {facts.map((fact, i) => {
      // The catalog page names a field and its value in words. A field it cannot name shows its value alone.
      const named = describe({ value: fact }, tr, read.form);
      return <p key={i}>{named ? named.title + " · " + named.value : <>{fact.label ?? fact.number} {fact.unit !== "category" && fact.unit}</>}
        {" "}<Sources tr={tr} list={fact.proofs}/></p>;
    })}
    {measurements.series.map((series, i) => <div key={i}>
      <p>{series.kind} · {series.setup.rig} · {series.setup.method} {series.setup.methodVersion} · {series.setup.channel}</p>
      <p>{series.samples.map(v => v.hz + " Hz · " + v.value + " " + series.unit).join(" / ")}</p>
      {series.uncertainty != null && <p>± {series.uncertainty} {series.unit}</p>}
      {!!series.incompatibleWith.length && <p>{tr ? "Kıyaslanamaz" : "Incompatible"} · {series.incompatibleWith.join(", ")}</p>}
      <Sources tr={tr} list={series.proofs}/>
    </div>)}
    {opinions.groups.map((group, i) => <div key={i}>
      <p>{issueGroups.includes(i) && (tr ? "Sorun · " : "Issue · ")}{group.field} · {group.topic} · {group.setting}</p>
      <p>{tr ? "Olumlu / Karma / Olumsuz" : "Positive / Mixed / Negative"} · {group.positive} / {group.mixed} / {group.negative}</p>
      <Sources tr={tr} list={group.references}/>
    </div>)}
    {(opinions.truncated || measurements.truncated) && <small>{tr ? "Verilerin bir bölümü gösteriliyor." : "Only a subset is shown."}</small>}
  </article>;
}
