import { useParams } from "react-router";

export default function Home() {
  const tr = useParams().lang === "tr";
  return <>
    <h1>The Audiophile Catalog</h1>
    <a href="/account">{tr ? "Hesap" : "Account"}</a>
    <form method="get" action={tr ? "/tr/catalog" : "/en/catalog"}>
      <label>{tr ? "Pazar" : "Market"} <input name="market" defaultValue="TR" required pattern="[a-zA-Z]{2}" /></label>
      <label>{tr ? "Teslimat ülkesi" : "Delivery country"} <input name="shipTo" defaultValue="TR" required pattern="[a-zA-Z]{2}" /></label>
      <label>{tr ? "Para birimi" : "Currency"} <input name="currency" defaultValue="TRY" required pattern="[a-zA-Z]{3}" /></label>
      <button>{tr ? "Kataloğu aç" : "Open catalog"}</button>
    </form>
  </>;
}
