import { LocalTime } from "./Reading";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Pending } from "./Pending";
import c from "./studio.module.css";
import { flushSync } from "react-dom";
import { discussion, type Comment, type Thread, type Write } from "./discussion";

// `unsure` holds the words whose answer was lost: they may be saved already.
type Draft = { text?: string; pen?: string; unsure?: string };
const maybeSaved = (tr: boolean) => tr ? "Kaydedilmiş olabilir. Yeniden denemeden önce listeyi kontrol et." : "It may be saved. Check the list before trying again.";
/** A field warns while it holds the words whose answer was lost. */
const warns = (draft: Draft) => draft.unsure !== undefined && draft.unsure === draft.text;
type Drafts = Map<string, Draft>;
// The session that wrote the unsent words of a page. Null stands for a guest.
const owners = new WeakMap<Drafts, string | null>();

/** Call `leave` when the page hides or the account changes, and `enter` whenever the page may show private words. */
function watchVisit(leave: () => void, enter = () => {}) {
  const changes = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("account-change");
  const resume = () => { if (!document.hidden) enter(); };
  const refresh = () => { leave(); resume(); };
  changes?.addEventListener("message", refresh);
  window.addEventListener("pagehide", leave);
  window.addEventListener("pageshow", resume);
  document.addEventListener("visibilitychange", refresh);
  resume();
  return () => {
    changes?.close();
    window.removeEventListener("pagehide", leave);
    window.removeEventListener("pageshow", resume);
    document.removeEventListener("visibilitychange", refresh);
  };
}

/** Unsent words by product and comment. The page owns them, so they outlive a closed card, a view and a short outage. */
export function useDrafts(): Drafts {
  const [drafts] = useState(() => new Map<string, Draft>());
  useEffect(() => watchVisit(() => drafts.clear()), [drafts]);
  return drafts;
}

export function Comments({ product, drafts, tr = false }: { product: string; drafts: Drafts; tr?: boolean }) {
  const [epoch, reset] = useState(0);
  const [visible, show] = useState(false);
  useEffect(() => watchVisit(() => flushSync(() => { show(false); reset(value => value + 1); }), () => show(true)), []);
  return visible && <Discussion key={product + ":" + epoch} product={product} drafts={drafts} tr={tr}/>;
}

type Api = ReturnType<typeof discussion>;
// One open level of the conversation. The empty key is the product itself.
type Branch = { items: Comment[]; more: boolean; member: { myName: string | null } | null };
// How far a level has been read. New comments push its last one to a later page.
type Extent = { pages: number; last?: string };
const root = "";
const deepest = 3;
const pageSize = 25;

/** Identifiers fall with age. Read until the last comment on screen is covered, and add nothing older than it. */
async function readBranch(api: Api, key: string, extent: Extent): Promise<Branch | null> {
  const { pages, last } = extent, items: Comment[] = [];
  for (let after: string | null = null, i = 1; ; i++) {
    const page: Thread | null = await api.list(key || null, after);
    // A deleted cursor moves the page boundary. A missing parent has no replies to show.
    if (!page) return after ? readBranch(api, key, extent) : null;
    items.push(...page.items);
    after = page.next;
    if (after && (i < pages || last && after > last)) continue;
    const shown = last && i > pages ? items.filter(item => item.id >= last) : items;
    return { items:shown, more:!!after || shown.length < items.length, member:"myName" in page ? { myName:page.myName as string | null } : null };
  }
}

/** The caller owns the draft, so the words survive when their field leaves the page. */
function Composer({ at, claim, myName, draft, reply = false, working, tr, submit, cancel }: {
  at: string; claim: (at: string) => string | undefined; myName: string | null; draft: Draft; reply?: boolean; working: boolean; tr: boolean;
  submit: (text: string, name: string) => void; cancel?: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [, redraw] = useState(0);
  useEffect(() => {
    // Set as a value: default text would become part of the label.
    const box = field.current!, active = document.activeElement, mine = claim(at);
    if (draft.text) box.value = draft.text;
    // The field that is due the keyboard takes it. A reply whose comment left stands outside every comment and takes it when nothing else holds it.
    if (mine) (box.form!.elements.namedItem(mine) as HTMLElement | null)?.focus();
    else if (reply && !box.closest("article") && (!active || active.contains(box))) box.focus();
  }, []);
  return <form data-at={at} onKeyDown={event => { if (cancel && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); } }}
    onInput={event => {
      const data = new FormData(event.currentTarget);
      draft.text = String(data.get("text"));
      if (!myName) draft.pen = String(data.get("pen"));
      // The warning shows next to the words that were sent, and next to no others.
      if (draft.unsure !== undefined) redraw(value => value + 1);
    }}
    onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      submit(String(data.get("text")), myName ?? String(data.get("pen")));
    }}>
    {myName ? !reply && <p>{tr ? "Görünen adın" : "Posting as"} {myName}</p> :
      <label>{tr ? "Görünen ad" : "Display name"} <input name="pen" defaultValue={draft.pen} required minLength={2} maxLength={32}/></label>}
    {!reply && <p>{tr ? "Yorumlarını herkes, görünen adını üyeler okuyabilir." : "Everyone can read your comments. Members see your display name."}</p>}
    <label>{reply ? tr ? "Yanıt" : "Reply" : tr ? "Yorum" : "Comment"} <textarea ref={field} name="text" required maxLength={2000}/></label>
    {warns(draft) && <p role="status">{maybeSaved(tr)}</p>}
    <button aria-disabled={working}>{reply ? tr ? "Yanıtı gönder" : "Post reply" : tr ? "Yorum gönder" : "Post comment"}</button>
    {cancel && <button type="button" onClick={cancel}>{tr ? "Vazgeç" : "Cancel"}</button>}
  </form>;
}

function Discussion({ product, drafts, tr }: { product: string; drafts: Drafts; tr: boolean }) {
  const [branches, display] = useState<Record<string, Branch>>({});
  const [client, setClient] = useState<Api>();
  const [note, notice] = useState<{ at: string; text: string; from?: string; signIn?: true }>();
  const [working, busy] = useState<string>();
  const [replying, reply] = useState<string>();
  const [sent, count] = useState(0);
  const [reload, retry] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const open = useRef(new Map<string, Extent>([[root,{ pages:1 }]]));
  const revision = useRef(0);
  // The field that is due the keyboard when it appears: its button was pressed, or it was in use when the conversation closed.
  const due = useRef<{ at: string; field: string; back: boolean } | undefined>(undefined);
  // The reply that is open now, for an answer that arrives later.
  const answering = useRef(replying);
  answering.current = replying;

  const gone = tr ? "Bu yorum artık yok." : "This comment is no longer available.";
  const saved = tr ? "Kaydedildi. Liste birazdan yenilenir." : "Saved. The list will refresh shortly.";
  const slot = (key: string) => product + "/" + key;
  function draftOf(key: string) {
    const draft = drafts.get(slot(key)) ?? {};
    drafts.set(slot(key),draft);
    return draft;
  }
  /** The names and words of others leave with the conversation. The reader's own unsent words stay until the server ends the session. */
  function close(text?: string, signedOut = false) {
    if (signedOut) drafts.clear();
    const active = document.activeElement;
    if (heading.current?.parentElement?.contains(active)) {
      // The control in use leaves with the conversation. The heading stays and takes the keyboard, and a field in use is remembered.
      const at = active?.closest<HTMLElement>("form")?.dataset.at, field = active?.getAttribute("name");
      if (at !== undefined && field) due.current = { at, field, back:true };
      heading.current.focus();
    }
    display({});
    setClient(undefined);
    if (text) notice({ at:root, text, signIn:signedOut || undefined });
  }
  /** The name of the field that is due the keyboard in this form, once. A field that waits for it after a close gets it only while the keyboard still rests at the heading. */
  function claim(at: string) {
    const want = due.current;
    if (want?.at !== at) return;
    due.current = undefined;
    if (!want.back || document.activeElement === heading.current) return want.field;
  }
  /** The control in use has just left the page. A reader who moved on keeps the focus. */
  const idle = () => document.activeElement?.contains(heading.current) ?? true;

  // A read that started before a later change must not overwrite the newer totals. True means that the list on screen is this read.
  async function sync(api: Api, keys = [...open.current.keys()]) {
    const started = revision.current;
    const found = await Promise.all(keys.map(async key => [key, await readBranch(api, key, open.current.get(key) ?? { pages:1 })] as const));
    if (api.closed || started !== revision.current) return;
    if (found.some(([key,branch]) => !branch && key === root)) throw new Error("Discussion unavailable");
    for (const [key,branch] of found)
      if (branch) open.current.set(key,{ pages:1, ...open.current.get(key), last:branch.items.at(-1)?.id }); else open.current.delete(key);
    flushSync(() => display(shown => Object.fromEntries([
      ...Object.entries(shown).filter(([key]) => open.current.has(key) && !keys.includes(key)),
      ...found.filter((row): row is readonly [string, Branch] => !!row[1])
    ])));
    return true;
  }
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    function shut() {
      const out = api.signedOut;
      controller.abort();
      close(out ? tr ? "Oturumun sona erdi." : "Your session ended." :
        tr ? "Yorumlar alınamadı. Yeniden açmayı dene." : "Comments unavailable. Reopen this discussion.", out);
    }
    const api = discussion(product, fetch, controller.signal, () => {
      if (!active) return;
      active = false;
      flushSync(() => { close(); retry(value => value + 1); });
    });
    let timeout: number, missed = 0;
    async function load(initial: boolean) {
      const started = revision.current;
      try {
        if (initial) {
          // A guest, a new session and another account do not find the words of the session before.
          const session = await api.begin();
          if (owners.get(drafts) !== session) { drafts.clear(); reply(undefined); }
          owners.set(drafts,session);
        }
        const drawn = await sync(api);
        if (!active) return;
        missed = 0;
        // The list that a saved comment was waiting for is here.
        if (drawn) notice(now => now?.text === saved ? undefined : now);
        setClient(api);
      } catch {
        // A short outage keeps the conversation. Member content still ends at its own deadline.
        if (active && (initial || api.closed || started === revision.current && ++missed > 3)) return shut();
      }
      if (active) timeout = window.setTimeout(() => void load(false), 15000);
    }
    display({});
    notice(undefined);
    busy(undefined);
    void load(true);
    return () => { active = false; window.clearTimeout(timeout); controller.abort(); };
  }, [product, reload, tr]);

  /** Run one action at a time and show its answer next to the comment that caused it. */
  async function act(at: string, task: (api: Api) => Promise<string | void>) {
    if (!client || working !== undefined) return;
    busy(at);
    notice(undefined);
    try {
      const text = await task(client);
      // The comment itself may be gone by now. Its answer then belongs to the whole discussion.
      if (text) notice({ at:document.getElementById("comment-" + at) ? at : root, text, from:at });
    } catch {
      if (client.closed) {
        // The same words as a refused read: the reader learns one reason for one state.
        close(client.signedOut ? tr ? "Oturumun sona erdi." : "Your session ended." :
          tr ? "Yeniden denemeden önce oturumunu kontrol et." : "Check your session before trying again.", client.signedOut);
      } else notice({ at, text:tr ? "İşlem tamamlanamadı. Yeniden dene." : "Not completed. Try again." });
    } finally { busy(undefined); }
  }
  function change(at: string, input: Write, done?: () => void, unsure?: () => boolean) {
    return act(at, async api => {
      let outcome;
      try { outcome = await api.write(input); } catch (error) {
        if (input.method !== "POST") throw error;
        // The answer was lost, perhaps not the comment. Show the current list before another attempt.
        // After a passed deadline the conversation is already reading it again.
        if (!api.closed) {
          revision.current++;
          await sync(api).catch(() => {});
        }
        if (api.signedOut) throw error;
        // The field that still holds these words carries the warning. Without one it stands next to the comment.
        return unsure?.() ? undefined : maybeSaved(tr);
      }
      if (outcome === "name") return tr ? "Görünen adını kontrol et." : "Check your display name.";
      if (outcome === "wait") return tr ? "Bir dakika bekleyip yeniden dene." : "Wait a minute, then try again.";
      if (outcome === "done" && input.method === "PUT" && input.report) return tr ? "Bildirim gönderildi." : "Report sent.";
      revision.current++;
      if (outcome === "done") done?.();
      try { await sync(api); } catch (error) {
        // The answer to the action is known and is told, whatever became of the list. Only an ended session says more.
        if (api.signedOut) throw error;
        if (outcome === "done") {
          // The form in use left with the saved words, and no list came to take the keyboard.
          if (idle()) heading.current?.focus();
          return saved;
        }
      }
      if (idle()) {
        if (input.method === "POST" && outcome === "done") focusLatest(at);
        // A removed comment with replies keeps its place, and so does the keyboard.
        else if (outcome === "gone" || !("like" in input && input.like)) (document.getElementById("comment-" + at) ?? heading.current)?.focus();
      }
      if (outcome === "gone") return at ? gone :
        tr ? "Bu ürün artık yorum almıyor." : "This product no longer takes comments.";
    });
  }
  function post(parent: string, text: string, name: string) {
    const draft = draftOf(parent);
    void change(parent, { method:"POST", body:{ text, name, parent:parent || undefined } }, () => {
      if (!open.current.has(parent)) open.current.set(parent,{ pages:1 });
      // Words written while this comment was on its way belong to the next one.
      if (draft.text !== text) return;
      drafts.delete(slot(parent));
      if (parent) reply(now => now === parent ? undefined : now); else count(value => value + 1);
    }, () => {
      if (draft.text !== text) return false;
      // The words keep the mark, so a reply that was given up brings its warning back when it opens again.
      draft.unsure = text;
      // The top field is always there, also after a closed conversation returns. A reply has a field while it is open.
      return !parent || answering.current === parent;
    });
  }
  function focusLatest(parent: string) {
    const list = parent ? document.getElementById("replies-" + parent) : heading.current?.parentElement;
    list?.querySelector<HTMLElement>(":scope > article")?.focus();
  }
  function expand(key: string, pages: number) {
    void act(key, async api => {
      const before = open.current.get(key);
      open.current.set(key,{ ...before, pages });
      revision.current++;
      try { await sync(api,[key]); } catch (error) {
        if (before) open.current.set(key,before); else open.current.delete(key);
        throw error;
      }
      if (open.current.has(key)) {
        // The button leaves with the last page. Go on from the first comment it brought.
        const next = before?.last && idle() && document.getElementById("comment-" + before.last)?.nextElementSibling;
        if (next instanceof HTMLElement) next.focus();
        return;
      }
      revision.current++;
      // The comment is known to be gone, whatever becomes of the list. Only an ended session says more.
      try { await sync(api); } catch (error) { if (api.signedOut) throw error; }
      return gone;
    });
  }
  function fold(key: string) {
    const hidden = new Set<string>();
    const hide = (id: string) => { if (open.current.delete(id)) branches[id]?.items.forEach(item => { hidden.add(item.id); hide(item.id); }); };
    hide(key);
    revision.current++;
    reply(now => now && hidden.has(now) ? undefined : now);
    display(shown => Object.fromEntries(Object.entries(shown).filter(([id]) => open.current.has(id))));
  }

  const member = branches[root]?.member;
  const locked = working !== undefined;
  const pending = (at: string) => working === at && <Pending tr={tr} compact/>;
  const nameOf = (item: Comment) => item.text === null ? tr ? "Silinmiş yorum" : "Removed comment" :
    "name" in item ? item.name : tr ? "Anonim" : "Anonymous";

  // The comment under a reply can leave while the reply is being written. The words then move to the top.
  const adrift = member && replying && drafts.get(slot(replying))?.text &&
    !Object.values(branches).some(({ items }) => items.some(item => item.id === replying)) ? replying : undefined;
  // The line above a reply that lost its comment already says so. The same news from sending that reply is dropped before it shows.
  useLayoutEffect(() => { if (note?.text === gone && note.from === adrift) notice(undefined); }, [note, adrift]);
  const answer = (at: string) => note?.at === at && <p role="status">{note.text}</p>;

  // Called as a function, so a refresh leaves every open field in place.
  function level(key: string, depth: number, above?: Comment): ReactNode {
    const branch = branches[key];
    return branch && <>
      {branch.items.map(item => {
        const { id } = item, shown = !!branches[id], removed = item.text === null;
        return <article id={"comment-" + id} key={id} tabIndex={-1}>
          {above && depth > deepest && <p className={c.origin}>↳ {nameOf(above)}{above.text && " · " + above.text}</p>}
          {removed ? <em>{nameOf(item)}</em> : <strong>{nameOf(item)}</strong>} <LocalTime value={item.createdAt} tr={tr}/>
          {item.text && <p>{item.text}</p>}
          <div className={c.reactions}>
            {!removed && <span>{tr ? "Beğeni" : "Likes"} {item.likes}</span>}
            {!removed && "liked" in item && <button type="button" aria-disabled={locked} aria-pressed={item.liked} onClick={() =>
              void change(id, { method:item.liked ? "DELETE" : "PUT", id, like:true })}>
              {item.liked ? tr ? "Beğeniyi geri al" : "Unlike" : tr ? "Beğen" : "Like"}</button>}
            {!removed && member && <button type="button" aria-expanded={replying === id} onClick={() => {
              due.current = { at:id, field:"text", back:false };
              // The field that opens with the marked words takes the warning over from the line next to the comment.
              const waiting = drafts.get(slot(id));
              if (waiting && warns(waiting)) notice(now => now?.from === id && now.text === maybeSaved(tr) ? undefined : now);
              reply(replying === id ? undefined : id);
            }}>
              {tr ? "Yanıtla" : "Reply"}</button>}
            {(shown || item.replies > 0) && <button type="button" aria-disabled={locked} aria-expanded={shown}
              aria-controls={shown ? "replies-" + id : undefined} onClick={() => { if (!shown) expand(id,1); else if (!locked) fold(id); }}>
              {shown ? tr ? "Yanıtları gizle" : "Hide replies" : tr ? "Yanıtları göster" : "Show replies"} ({item.replies})</button>}
            {!removed && "mine" in item && (item.mine ? <button type="button" data-final aria-disabled={locked} aria-label={tr ? "Yorumu sil" : "Delete comment"}
              onClick={() => {
                if (!locked && window.confirm(tr ? "Yorum silinsin mi? Geri alınamaz." : "Delete this comment? This cannot be undone."))
                  void change(id, { method:"DELETE", id, like:false });
              }}>{tr ? "Sil" : "Delete"}</button> :
              <button type="button" aria-disabled={locked} aria-label={tr ? "Yorumu bildir" : "Report comment"}
                onClick={() => void change(id, { method:"PUT", id, like:false, report:true })}>{tr ? "Bildir" : "Report"}</button>)}
          </div>
          {member && replying === id && <Composer at={id} claim={claim} reply myName={member.myName} draft={draftOf(id)} working={locked} tr={tr}
            submit={(text,name) => post(id,text,name)} cancel={() => {
              reply(undefined);
              document.getElementById("comment-" + id)?.focus();
            }}/>}
          {pending(id)}{answer(id)}
          {shown && <div className={c.replies} id={"replies-" + id} role="group" data-deep={depth >= deepest || undefined}
            aria-label={(tr ? "Yanıtlar · " : "Replies · ") + nameOf(item)}>{level(id,depth+1,item)}</div>}
        </article>;
      })}
      {branch.more && <button type="button" className={c.older} aria-disabled={locked} onClick={() => expand(key,Math.floor(branch.items.length/pageSize)+1)}>
        {key ? tr ? "Daha fazla yanıt" : "More replies" : tr ? "Eski yorumlar" : "Older comments"}</button>}
    </>;
  }

  return <section className={c.discussion} aria-label={tr ? "Ürün yorumları" : "Product comments"}>
    <h2 ref={heading} tabIndex={-1}>{tr ? "Yorumlar" : "Comments"}</h2>
    {!branches[root] && !note && <Pending tr={tr} compact/>}
    {branches[root] && !branches[root].items.length && <p>{tr ? "Henüz yorum yok." : "No comments yet."}</p>}
    {branches[root] && !member && <a href={tr ? "/tr/login" : "/en/login"}>{tr ? "Yorum yapmak için giriş yap" : "Sign in to comment"}</a>}
    {member && <Composer key={sent} at={root} claim={claim} myName={member.myName} draft={draftOf(root)} working={locked} tr={tr} submit={(text,name) => post(root,text,name)}/>}
    {pending(root)}{answer(root)}
    {adrift && <>
      <p role="status">{tr ? "Bu yorum artık yok. Yazdığın yanıt duruyor." : "This comment is gone. Your reply is still here."}</p>
      <Composer key={adrift} at={adrift} claim={claim} reply myName={member!.myName} draft={draftOf(adrift)} working={locked} tr={tr}
        submit={(text,name) => post(adrift,text,name)} cancel={() => { drafts.delete(slot(adrift)); reply(undefined); heading.current?.focus(); }}/>
      {pending(adrift)}
    </>}
    {!branches[root] && note && <div className={c.ways}>
      {note.signIn && <a href={tr ? "/tr/login" : "/en/login"}>{tr ? "Yeniden giriş yap" : "Sign in again"}</a>}
      {/* Starts over from the first page. A reply in progress waits under its comment. */}
      <button type="button" onClick={() => { open.current = new Map([[root,{ pages:1 }]]); reply(undefined); due.current = undefined; heading.current?.focus(); retry(value => value + 1); }}>
        {tr ? "Yorumları yeniden aç" : "Reopen comments"}</button>
    </div>}
    {level(root,0)}
  </section>;
}
