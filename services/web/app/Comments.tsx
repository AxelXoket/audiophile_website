import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { discussion, type Thread } from "./discussion";

type Position = { parent: string | null; after: string | null };
const first: Position = { parent: null, after: null };

export function Comments({ product }: { product: string }) {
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
  return visible && <ThreadPage key={product + ":" + epoch} product={product} />;
}

function ThreadPage({ product }: { product: string }) {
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
          notice("Comments unavailable. Reopen this discussion.");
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
  }, [current, product, reload]);
  async function change(input: Parameters<ReturnType<typeof discussion>["write"]>[0]) {
    if (!client || working) return;
    busy(true);
    try {
      if (!await client.write(input)) {
        notice("Check your display name.");
        return;
      }
      if (input.method === "PUT" && input.report) { notice("Report sent."); return; }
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
      notice("Check your session before trying again.");
    } finally { busy(false); }
  }
  const member = page && "myName" in page ? page : null;
  return <section aria-label="Product comments">
    <h2>{current.parent ? "Replies" : "Comments"}</h2>
    {path.length > 1 && <button disabled={working} onClick={() => move(path.slice(0,-1))}>Back to thread</button>}
    {status && <p role="status">{status}</p>}
    {!page && status && <button onClick={() => { move([first]); retry(value => value + 1); }}>Reopen comments</button>}
    {page && !member && <a href="/account">Sign in to comment</a>}
    {member && <form key={reload} onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      void change({ method: "POST", body: { text: String(data.get("text")),
        name: member.myName ?? String(data.get("pen")), parent: current.parent ?? undefined } });
    }}>
      {member.myName ? <p>Posting as {member.myName}</p> :
        <label>Display name <input name="pen" required minLength={2} maxLength={32} /></label>}
      <p>Everyone can read your comments. Members see your display name.</p>
      <label>Comment <textarea name="text" required maxLength={2000} /></label>
      <button disabled={working}>{current.parent ? "Post reply" : "Post comment"}</button>
    </form>}
    {page?.items.map(item => <article id={"comment-" + item.id} key={item.id}>
      <strong>{"name" in item ? item.name : "Anonymous"}</strong>
      <p>{item.text}</p>
      <time dateTime={item.createdAt}>{item.createdAt}</time>
      <p>Likes {item.likes}</p>
      {"liked" in item && <>
        <button disabled={working} aria-pressed={item.liked} onClick={() => void change({
          method: item.liked ? "DELETE" : "PUT", id: item.id, like: true
        })}>{item.liked ? "Unlike" : "Like"}</button>
        {!item.mine && <button disabled={working} onClick={() =>
          void change({ method: "PUT", id: item.id, like: false, report: true })}>Report comment</button>}
        {item.mine && <button disabled={working} onClick={() =>
          void change({ method: "DELETE", id: item.id, like: false })}>Delete comment</button>}
      </>}
      {(member || item.replies > 0) && <button disabled={working} onClick={() =>
        move([...path, { parent: item.id, after: null }])}>{member ? "Reply" : "Replies"} ({item.replies})</button>}
    </article>)}
    {page?.next && <button disabled={working} onClick={() =>
      move([...path, { ...current, after: page.next }])}>Older comments</button>}
  </section>;
}
