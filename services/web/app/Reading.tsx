import { Fragment, useEffect, useState } from "react";
import { catalog, displayTime, secureLink, type Page } from "./catalog";
import { Pending } from "./Pending";
import { watchDisplay } from "./display";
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

function useModel({ id, page, target, resolve = false }: Model) {
  const code = publicId(id);
  const { market, shipTo, currency } = target ?? page;
  const { lang } = page;
  const key = JSON.stringify([code,market,shipTo,currency,lang]);
  const [record, setRecord] = useState<{ key:string; title:string | null; about?:string; form?:string }>();
  useEffect(() => {
    if (!code || !resolve) return;
    const api = catalog(location.origin);
    return watchDisplay(async signal => {
      const row = await api.product({ market, shipTo, currency, lang }, code, signal);
      const { brand, model, form } = row.data!.variant, tr = lang === "tr";
      const weight = row.data!.fields?.find(field => field.value.kind === "weight");
      // What kind of headphone it is, and its weight when the catalog knows it.
      const about = [label("form", form, tr), weight && describe(weight, tr, form)?.value].filter(Boolean).join(" · ");
      return { title:brand + " " + model, about, form, remaining:displayTime(row) };
    }, (value, error) => setRecord(value ? { key,title:value.title,about:value.about,form:value.form } : error ? {key,title:null} : undefined));
  }, [code, resolve, market, shipTo, currency, lang, key]);
  const href = code && detailUrl({ lang, market, shipTo, currency }, code);
  const known = resolve && code && record?.key===key ? record : undefined;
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
