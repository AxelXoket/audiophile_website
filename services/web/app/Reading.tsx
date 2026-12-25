import { useEffect, useState } from "react";
import { catalog, displayTime, secureLink, type Page } from "./catalog";
import { Pending } from "./Pending";
import { watchDisplay } from "./display";
import { detailUrl, label, money } from "./catalogDesign";
import { publicId } from "./journey";
import type { components } from "./accounts.generated";
import c from "./studio.module.css";

type Evidence = components["schemas"]["CurrentEvidence"];
type Target = { market: string; shipTo: string; currency: string };

type Model = { id: string; page: Page; target?: Target; resolve?: boolean; gone?: boolean };

function useModel({ id, page, target, resolve = false }: Model) {
  const code = publicId(id);
  const { market, shipTo, currency } = target ?? page;
  const { lang } = page;
  const key = JSON.stringify([code,market,shipTo,currency,lang]);
  const [record, setRecord] = useState<{ key:string; title:string | null }>();
  useEffect(() => {
    if (!code || !resolve) return;
    const api = catalog(location.origin);
    return watchDisplay(async signal => {
      const row = await api.product({ market, shipTo, currency, lang }, code, signal);
      const { brand, model } = row.data!.variant;
      return { title:brand + " " + model, remaining:displayTime(row) };
    }, (value, error) => setRecord(value ? { key,title:value.title } : error ? {key,title:null} : undefined));
  }, [code, resolve, market, shipTo, currency, lang, key]);
  const href = code && detailUrl({ lang, market, shipTo, currency }, code);
  return { href, title:resolve && code && record?.key===key ? record.title : undefined };
}

export function ProductLink(props: Model) {
  const { href, title } = useModel({ ...props, resolve:props.resolve && !props.gone });
  // A model that left the catalog has no page and no name to read. Its code is all that is left of it.
  if (props.gone) return <span data-gone>{props.id} <small>{props.page.lang === "tr" ? "Artık katalogda yok" : "No longer in the catalog"}</small></span>;
  return href ? <a href={href}>{title || props.id}</a> : <span>{props.id}</span>;
}

export function SelectedModel({id,page}: Pick<Model,"page" | "id">) {
  const { title } = useModel({id,page,resolve:true});
  if (title===undefined) return <Pending tr={page.lang==="tr"} compact/>;
  return <span data-model={id}>{title ?? id}</span>;
}

function formatTimes(tr:boolean, day:boolean, timeZone?:string) {
  return new Intl.DateTimeFormat(tr ? "tr-TR" : "en-GB", {
    day:"numeric", month:"short", year:"numeric", timeZone,
    ...(!day && { hour:"2-digit", minute:"2-digit", hourCycle:"h23", timeZoneName:"shortOffset" })
  });
}

const clocks = [false,true].map(tr => [false,true].map(day => ({ fallback:formatTimes(tr,day,"UTC"), local:formatTimes(tr,day) })));

/** With `day` the hour is left out. The full time stays in the title. */
export function LocalTime({ value,tr,day = false }: { value:string; tr:boolean; day?:boolean }) {
  // The first render is identical on the server and the client.
  const [local,setLocal] = useState(false);
  useEffect(() => setLocal(true), []);
  const zone = clocks[+tr][+day];
  return <time dateTime={value} title={value}>{(local ? zone.local : zone.fallback).format(new Date(value))}</time>;
}

function Sources({ list,tr }: { tr:boolean; list: {source:string; url:string; observedAt:string; expiresAt:string; license?:string}[] }) {
  return <small>{list.map((item, i) => secureLink(item.url) &&
    <a key={i} href={item.url} rel="noreferrer">{item.source} · <LocalTime value={item.observedAt} tr={tr}/> {item.license}</a>)}</small>;
}

export function Reading({ evidence, page }: { evidence: Evidence; page: Page }) {
  const tr = page.lang === "tr";
  return <>{evidence.items.map(item => {
    if (!("variantId" in item)) return null;
    const { variantId, offer, facts, opinions, measurements, issueGroups } = item;
    return <article className={c.report} key={variantId}>
      <h3><ProductLink id={variantId} page={page} target={offer?.destination}/></h3>
      {offer ? <p>{money(offer.total,offer.destination.currency,tr)} · {label("condition", offer.condition ?? "unknown", tr)} · <LocalTime value={offer.observedAt} tr={tr}/>
        {" "}{offer.url ? <a href={offer.url} rel="noreferrer">{offer.source}</a> : offer.source}</p> :
        <p>{tr ? "Uygun güncel teklif yok." : "No eligible current offer."}</p>}
      {facts.map((fact, i) => <p key={i}>{fact.kind} · {fact.label ?? fact.number} {fact.unit !== "category" && fact.unit}
        <Sources tr={tr} list={fact.proofs}/></p>)}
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
  })}</>;
}
