import { LocalTime } from "./Reading";
import { useEffect, useRef, useState } from "react";
import { Pending } from "./Pending";
import c from "./studio.module.css";
import { flushSync } from "react-dom";
import { discussion, type Thread } from "./discussion";

type Position = { parent: string | null; after: string | null };
const first: Position = { parent: null, after: null };

export function Comments({ product, tr = false }: { product: string; tr?: boolean }) {
  const [epoch, reset] = useState(0);
  const [visible, show] = useState(false);
  useEffect(() => {
    const changes = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("account-change");
    const leave = () => flushSync(() => { show(false); reset(value => value + 1); });
    const enter = () => { if (!document.hidden) show(true); };
    const refresh = () => { leave(); enter(); };
    changes?.addEventListener("message", refresh);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", enter);
    document.addEventListener("visibilitychange", refresh);
    enter();
    return () => {
      changes?.close();
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", enter);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return visible && <ThreadPage key={product + ":" + epoch} product={product} tr={tr}/>;
}

function ThreadPage({ product, tr }: { product: string; tr:boolean }) {
  const [page, display] = useState<Thread>();
  const [status, notice] = useState("");
  const [working, busy] = useState(false);
  const [path, setPath] = useState([first]);
  const [reload, retry] = useState(0);
  const [client, setClient] = useState<ReturnType<typeof discussion>>();
  const current = path.at(-1)!;
  const revision = useRef(0);
  function move(next: Position[]) {
    // Never submit a draft through the previous thread's session.
    display(undefined);
    setClient(undefined);
    notice("");
    setPath(next);
  }
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const api = discussion(product, fetch, controller.signal, () => {
      if (!active) return;
      active = false;
      flushSync(() => { display(undefined); setClient(undefined); retry(value => value + 1); });
    });
    let timeout: number;
    async function load(initial: boolean) {
      const started = revision.current;
      try {
        if (initial) await api.begin();
        const result = await api.list(current.parent, current.after);
        if (!active) return;
        if (started === revision.current) display(result);
        setClient(api);
      } catch {
        if (active && (api.closed || started === revision.current)) {
          controller.abort();
          display(undefined);
          setClient(undefined);
          notice(tr ? "Yorumlar alınamadı. Yeniden açmayı dene." : "Comments unavailable. Reopen this discussion.");
          return;
        }
      }
      if (active) timeout = window.setTimeout(() => void load(false), 15000);
    }
    display(undefined);
    notice("");
    busy(false);
    void load(true);
    return () => { active = false; window.clearTimeout(timeout); controller.abort(); };
  }, [current, product, reload, tr]);
  async function change(input: Parameters<ReturnType<typeof discussion>["write"]>[0]) {
    if (!client || working) return;
    busy(true);
    try {
      if (!await client.write(input)) {
        notice(tr ? "Görünen adını kontrol et." : "Check your display name.");
        return;
      }
      if (input.method === "PUT" && input.report) { notice(tr ? "Bildirim gönderildi." : "Report sent."); return; }
      if (input.method !== "POST" && input.like) {
        // A poll started before the like must not overwrite the refreshed totals.
        revision.current++;
        display(await client.list(current.parent, current.after));
        return;
      }
      if (current.after) move([...path.slice(0,-1), { ...current, after: null }]);
      else retry(value => value + 1);
    } catch {
      client.close();
      setClient(undefined);
      display(undefined);
      notice(tr ? "Yeniden denemeden önce oturumunu kontrol et." : "Check your session before trying again.");
    } finally { busy(false); }
  }
  const member = page && "myName" in page ? page : null;
  return <section className={c.discussion} aria-label={tr ? "Ürün yorumları" : "Product comments"}>
    <h2>{current.parent ? tr ? "Yanıtlar" : "Replies" : tr ? "Yorumlar" : "Comments"}</h2>
    {(working || (!page && !status)) && <Pending tr={tr} compact/>}
    {page && !page.items.length && <p>{tr ? "Henüz yorum yok." : "No comments yet."}</p>}
    {path.length > 1 && <button disabled={working} onClick={() => move(path.slice(0,-1))}>{tr ? "Yazışmaya dön" : "Back to thread"}</button>}
    {status && <p role="status">{status}</p>}
    {!page && status && <button onClick={() => { move([first]); retry(value => value + 1); }}>{tr ? "Yorumları yeniden aç" : "Reopen comments"}</button>}
    {page && !member && <a href={tr ? "/tr/login" : "/en/login"}>{tr ? "Yorum yapmak için giriş yap" : "Sign in to comment"}</a>}
    {member && <form key={reload} onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      void change({ method: "POST", body: { text: String(data.get("text")),
        name: member.myName ?? String(data.get("pen")), parent: current.parent ?? undefined } });
    }}>
      {member.myName ? <p>{tr ? "Görünen adın" : "Posting as"} {member.myName}</p> :
        <label>{tr ? "Görünen ad" : "Display name"} <input name="pen" required minLength={2} maxLength={32} /></label>}
      <p>{tr ? "Yorumlarını herkes, görünen adını üyeler okuyabilir." : "Everyone can read your comments. Members see your display name."}</p>
      <label>{tr ? "Yorum" : "Comment"} <textarea name="text" required maxLength={2000} /></label>
      <button disabled={working}>{current.parent ? tr ? "Yanıtla" : "Post reply" : tr ? "Yorum gönder" : "Post comment"}</button>
    </form>}
    {page?.items.map(item => <article id={"comment-" + item.id} key={item.id}>
      <strong>{"name" in item ? item.name : tr ? "Anonim" : "Anonymous"}</strong>
      <p>{item.text}</p>
      <LocalTime value={item.createdAt} tr={tr}/>
      <p>{tr ? "Beğeni" : "Likes"} {item.likes}</p>
      {"liked" in item && <>
        <button disabled={working} aria-pressed={item.liked} onClick={() => void change({
          method: item.liked ? "DELETE" : "PUT", id: item.id, like: true
        })}>{item.liked ? tr ? "Beğeniyi geri al" : "Unlike" : tr ? "Beğen" : "Like"}</button>
        {!item.mine && <button disabled={working} onClick={() =>
          void change({ method: "PUT", id: item.id, like: false, report: true })}>{tr ? "Yorumu bildir" : "Report comment"}</button>}
        {item.mine && <button disabled={working} onClick={() =>
          void change({ method: "DELETE", id: item.id, like: false })}>{tr ? "Yorumu sil" : "Delete comment"}</button>}
      </>}
      {(member || item.replies > 0) && <button disabled={working} onClick={() =>
        move([...path, { parent: item.id, after: null }])}>{member ? tr ? "Yanıtla" : "Reply" : tr ? "Yanıtlar" : "Replies"} ({item.replies})</button>}
    </article>)}
    {page?.next && <button disabled={working} onClick={() =>
      move([...path, { ...current, after: page.next }])}>{tr ? "Eski yorumlar" : "Older comments"}</button>}
  </section>;
}
