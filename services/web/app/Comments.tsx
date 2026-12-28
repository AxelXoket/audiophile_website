import { LocalTime } from "./Reading";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Pending, Send } from "./Pending";
import { Fold } from "./Story";
import c from "./studio.module.css";
import { flushSync } from "react-dom";
import type { Login } from "./account";
import { hold, share } from "./display";
import { discussion, type Comment, type Thread, type Write } from "./discussion";

// `unsure` holds the words whose answer was lost: they may be saved already.
type Draft = { text?: string; pen?: string; unsure?: string };
const maybeSaved = (tr: boolean) => tr ? "Kaydedilmiş olabilir. Yeniden denemeden önce listeyi kontrol et." : "It may be saved. Check the list before trying again.";
/** A field warns while it holds the words whose answer was lost. */
const warns = (draft: Draft) => draft.unsure !== undefined && draft.unsure === draft.text;
type Drafts = Map<string, Draft>;
// The session that wrote the unsent words of a page. Null stands for a guest.
const owners = new WeakMap<Drafts, string | null>();

/** Unsent words by product and comment. The page owns them, so they outlive a closed card, a view, a look at another tab and a short outage.
 * They end with the login that wrote them and with a page that the browser freezes. */
export function useDrafts(): Drafts {
  const [drafts] = useState(() => new Map<string, Draft>());
  useEffect(() => {
    const changes = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("account-change"), clear = () => drafts.clear();
    changes?.addEventListener("message", clear);
    window.addEventListener("pagehide", clear);
    return () => { changes?.close(); window.removeEventListener("pagehide", clear); };
  }, [drafts]);
  return drafts;
}

/** Who reads the page, as its account read it: nobody knows yet, a guest, or a login. The comments ask for nothing of that themselves. */
export type Reader = { login?: Login | null; offline: boolean; renew: () => void };

/** The panel of the comments. It outlives the conversation inside, which starts over with another login. On a page that still
    `waits` for its content the heading alone stands, so nothing below it moves later. */
export function Comments({ product, drafts, reader, tr = false, waits }: { product: string; drafts: Drafts; reader: Reader; tr?: boolean; waits?: boolean }) {
  const [frozen, freeze] = useState(true);
  const [open, turn] = useState(false);
  const [count, tell] = useState<string>();
  const inside = useRef<HTMLElement>(null);
  useEffect(() => {
    if (waits) return;
    // The page notes the place of its reader before it freezes. It has to hear of that first, so the comments listen only once it has started.
    const leave = () => flushSync(() => freeze(true)), enter = () => freeze(false);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", enter);
    enter();
    return () => { window.removeEventListener("pagehide", leave); window.removeEventListener("pageshow", enter); };
  }, [waits]);
  const { login, offline } = reader;
  return <Fold name={product + "/comments"} title={tr ? "Yorumlar" : "Comments"} label={tr ? "Ürün yorumları" : "Product comments"} look={c.discussion} count={count} inside={inside} turned={turn}>
    {frozen ? null : login === undefined && !offline ? <Pending tr={tr} compact/> :
      <Discussion key={product + ":" + (login ? login.tag : login)} product={product} drafts={drafts} reader={reader} tr={tr} inside={inside} open={open} tell={tell}/>}
  </Fold>;
}

type Api = ReturnType<typeof discussion>;
// A model can stand in its card and in the quick view over it. When one of the two has written, the other reads the list again.
const written = new EventTarget();
// One open level of the conversation. The empty key is the product itself.
type Branch = { items: Comment[]; more: boolean; member: { myName: string | null } | null };
// How far a level has been read. New comments push its last one to a later page.
type Extent = { pages: number; last?: string };
const root = "";
const deepest = 3;
const pageSize = 25;

/** One button of the conversation, and whether its own request runs. No other button waits for it. */
type Wait = { tr: boolean; own: string; sending?: string };

/** The same comment with the reader's like put on it or taken off. A list that already says so stays as it is. */
const likedBy = (branches: Record<string, Branch>, id: string, on: boolean) => Object.fromEntries(Object.entries(branches).map(([key,branch]) =>
  [key,{ ...branch, items:branch.items.map(item => item.id === id && "liked" in item && item.liked !== on ?
    { ...item, liked:on, likes:item.likes + (on ? 1 : -1) } : item) }]));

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
function Composer({ at, claim, myName, draft, reply = false, send, tr, submit, cancel }: {
  at: string; claim: (at: string) => string | undefined; myName: string | null; draft: Draft; reply?: boolean; send: Wait; tr: boolean;
  submit: (text: string, name: string) => void; cancel?: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [, redraw] = useState(0);
  // The same field can stand in a card and in the quick view over it. Both show the words that the page keeps.
  useLayoutEffect(() => {
    const box = field.current!, name = box.form!.elements.namedItem("pen") as HTMLInputElement | null, { text = "", pen = "" } = draft;
    if (box.value !== text) box.value = text;
    if (name && name.value !== pen) name.value = pen;
  });
  useEffect(() => {
    // Set as a value: default text would become part of the label.
    const box = field.current!, active = document.activeElement, mine = claim(at);
    // The field that is due the keyboard takes it. A reply whose comment left stands outside every comment and takes it when nothing else holds it.
    if (mine) (box.form!.elements.namedItem(mine) as HTMLElement | null)?.focus();
    else if (reply && !box.closest("[id^=comment-]") && (!active || active.contains(box))) box.focus();
  }, []);
  return <form data-at={at} onKeyDown={event => { if (cancel && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); } }}
    onInput={event => {
      draft.text = field.current!.value;
      if (!myName) draft.pen = String(new FormData(event.currentTarget).get("pen"));
      // The warning shows next to the words that were sent, and next to no others.
      if (draft.unsure !== undefined) redraw(value => value + 1);
    }}
    onSubmit={event => {
      event.preventDefault();
      submit(field.current!.value, myName ?? String(new FormData(event.currentTarget).get("pen")));
    }}>
    {myName ? !reply && <p>{tr ? "Görünen adın" : "Posting as"} {myName}</p> :
      <label>{tr ? "Görünen ad" : "Display name"} <input name="pen" required minLength={2} maxLength={32}/></label>}
    {!reply && <p>{tr ? "Yorumlarını herkes, görünen adını üyeler okuyabilir." : "Everyone can read your comments. Members see your display name."}</p>}
    <label>{reply ? tr ? "Yanıt" : "Reply" : tr ? "Yorum" : "Comment"} <textarea ref={field} name="text" required maxLength={2000}/></label>
    {warns(draft) && <p role="status">{maybeSaved(tr)}</p>}
    <Send {...send}>{reply ? tr ? "Yanıtı gönder" : "Post reply" : tr ? "Yorum gönder" : "Post comment"}</Send>
    {cancel && <button type="button" onClick={cancel}>{tr ? "Vazgeç" : "Cancel"}</button>}
  </form>;
}

function Discussion({ product, drafts, reader, tr, inside, open:shown, tell }: {
  product: string; drafts: Drafts; reader: Reader; tr: boolean; inside: RefObject<HTMLElement | null>; open: boolean; tell: (count?: string) => void;
}) {
  const [branches, display] = useState<Record<string, Branch>>({});
  const [client, setClient] = useState<Api>();
  // One line for each button, so the answer to one press does not take the answer to another away.
  const [notes, notice] = useState<{ at: string; text: string; from?: string; own?: string; signIn?: true }[]>([]);
  // The comments that this reader took away. A like of one that was still on its way has nothing to tell.
  const { current:leaving } = useRef(new Set<string>());
  const [running, run] = useState<ReadonlySet<string>>(new Set());
  const [replying, reply] = useState<string>();
  const [sent, count] = useState(0);
  const [reload, retry] = useState(0);
  const [, redraw] = useState(0);
  const open = useRef(new Map<string, Extent>([[root,{ pages:1 }]]));
  const revision = useRef(0);
  // The field that is due the keyboard when it appears: its button was pressed, or it was in use when the conversation closed.
  const due = useRef<{ at: string; field: string; back: boolean } | undefined>(undefined);
  // Whether this conversation has told its number once.
  const counted = useRef(false);
  // The reply that is open now, for an answer that arrives later.
  const answering = useRef(replying);
  answering.current = replying;
  const latest = useRef({ reader, shown });
  latest.current = { reader, shown };
  const wake = useRef(() => {});

  const gone = tr ? "Bu yorum artık yok." : "This comment is no longer available.";
  const saved = tr ? "Kaydedildi. Liste birazdan yenilenir." : "Saved. The list will refresh shortly.";
  const slot = (key: string) => product + "/" + key;
  /** A comment or its replies in this conversation. The quick view may show the same ones over the card. */
  const part = (id: string) => inside.current?.querySelector<HTMLElement>("#" + id);
  function draftOf(key: string) {
    const draft = drafts.get(slot(key)) ?? {};
    drafts.set(slot(key),draft);
    return draft;
  }
  /** The names and words of others leave with the conversation. The reader's own unsent words stay until the server ends the session. */
  function close(text?: string, signedOut = false) {
    if (signedOut) drafts.clear();
    const active = document.activeElement;
    if (inside.current?.contains(active)) {
      // The control in use leaves with the conversation. The inside of the panel stays and takes the keyboard, and a field in use is remembered.
      const at = active?.closest<HTMLElement>("form")?.dataset.at, field = active?.getAttribute("name");
      if (at !== undefined && field) due.current = { at, field, back:true };
      inside.current.focus();
    }
    display({});
    setClient(undefined);
    if (text) notice([{ at:root, text, signIn:signedOut || undefined }]);
  }
  /** The name of the field that is due the keyboard in this form, once. A field that waits for it after a close gets it only while the keyboard still rests where that left it. */
  function claim(at: string) {
    const want = due.current;
    if (want?.at !== at) return;
    due.current = undefined;
    if (!want.back || document.activeElement === inside.current) return want.field;
  }
  /** Where the answer to a comment is told. The comment itself may be gone or out of sight. Its answer then belongs to the whole discussion. */
  const beside = (at: string) => part("comment-" + at) ? at : root;
  const say = (from: string, own: string, text: string) => notice(now =>
    [...now.filter(one => one.from !== from || one.own !== own),{ at:beside(from), text, from, own }]);
  /** The control in use has just left the page. A reader who moved on keeps the focus. */
  const idle = () => document.activeElement?.contains(inside.current) ?? true;

  // A read that started before a later change must not overwrite the newer totals. True means that the list on screen is this read.
  async function sync(api: Api, keys = [...open.current.keys()]) {
    const started = revision.current;
    const found = await Promise.all(keys.map(async key => [key, await readBranch(api, key, open.current.get(key) ?? { pages:1 })] as const));
    if (api.closed || started !== revision.current) return;
    if (found.some(([key,branch]) => !branch && key === root)) throw new Error("Discussion unavailable");
    // Replies that were hidden while they were read stay hidden.
    const kept = found.filter((row): row is readonly [string, Branch] => !!row[1] && open.current.has(row[0]));
    for (const [key,branch] of kept) open.current.set(key,{ pages:1, ...open.current.get(key), last:branch.items.at(-1)?.id });
    const missing = found.filter(([,branch]) => !branch).map(([key]) => key);
    for (const key of missing) open.current.delete(key);
    flushSync(() => display(shown => share(shown,Object.fromEntries([
      ...Object.entries(shown).filter(([key]) => open.current.has(key) && !keys.includes(key)), ...kept
    ]))));
    hold(inside.current,false);
    return missing;
  }
  /** Shows the list as it is after an action. A second action that ends meanwhile makes the read old, and it starts again. */
  async function draw(api: Api, keys?: string[]) {
    let missing;
    while (!(missing = await sync(api,keys)) && !api.closed);
    return missing;
  }
  useEffect(() => {
    const controller = new AbortController(), { login } = latest.current.reader, session = login ? login.tag : null;
    let active = true;
    function shut() {
      const out = api.signedOut;
      ready = false;
      window.clearTimeout(timeout);
      controller.abort();
      close(out ? tr ? "Oturumun sona erdi." : "Your session ended." :
        tr ? "Yorumlar alınamadı. Yeniden açmayı dene." : "Comments unavailable. Reopen this discussion.", out);
      hold(inside.current,false);
    }
    const api = discussion(product, fetch, controller.signal, () => latest.current.reader.login ?? null, () => {
      if (!active) return;
      active = false;
      hold(inside.current,true);
      flushSync(() => { close(); retry(value => value + 1); });
    });
    let timeout: number, missed = 0, ready = false, news = false;
    /** Nobody reads a closed panel or a hidden page. A closed panel has its first read for the number in its heading. */
    const asleep = () => document.hidden || !latest.current.shown && counted.current;
    async function load(initial: boolean) {
      window.clearTimeout(timeout);
      if (asleep()) return;
      const started = revision.current;
      try {
        const drawn = await sync(api);
        counted.current = true;
        if (!active) return;
        missed = 0;
        // The list that a saved comment was waiting for is here.
        if (drawn) notice(now => now.filter(one => one.text !== saved));
        setClient(api);
        ready = true;
      } catch {
        // A short outage keeps the conversation. Member content still ends at its own deadline.
        if (active && (initial || api.closed || started === revision.current && ++missed > 3)) return shut();
      }
      window.clearTimeout(timeout);
      if (active) timeout = window.setTimeout(() => void load(false), news ? 0 : 15000);
      news = false;
    }
    const awake = wake.current = () => { api.wake(); if (active) void load(!ready); };
    const hear = (event: Event) => {
      if ((event as CustomEvent).detail === api) return;
      // The words and their warning are known now, whatever becomes of the list.
      redraw(value => value + 1);
      // The first read of this view first learns who asks. The next one then follows at once.
      if (ready) void load(false); else news = true;
    };
    // The account did not answer, so nobody knows in whose name to ask.
    if (login === undefined) return shut();
    // A guest, a new session and another account do not find the words of the session before.
    if (owners.get(drafts) !== session) { drafts.clear(); reply(undefined); }
    owners.set(drafts,session);
    written.addEventListener(product,hear);
    document.addEventListener("visibilitychange",awake);
    display({});
    notice([]);
    run(new Set());
    void load(true);
    return () => { active = false; window.clearTimeout(timeout); controller.abort(); written.removeEventListener(product,hear); document.removeEventListener("visibilitychange",awake); };
  }, [product, reload, tr]);
  // A reader who opens the panel finds what is there and gets the news at once.
  useEffect(() => { if (shown && counted.current) wake.current(); }, [shown]);

  /** Run the action of one button and show its answer next to the comment that caused it. A second press on that button waits for the first. */
  async function act(at: string, own: string, task: (api: Api) => Promise<string | void>): Promise<true | void> {
    const key = own + at, place = beside(at);
    if (!client || running.has(key)) return;
    run(now => new Set(now).add(key));
    notice(now => now.filter(one => one.at !== place));
    try {
      const text = await task(client);
      if (text) say(at,own,text);
    } catch {
      if (client.closed) {
        // The same words as a refused read: the reader learns one reason for one state.
        close(client.signedOut ? tr ? "Oturumun sona erdi." : "Your session ended." :
          tr ? "Yeniden denemeden önce oturumunu kontrol et." : "Check your session before trying again.", client.signedOut);
      } else say(at,own,tr ? "İşlem tamamlanamadı. Yeniden dene." : "Not completed. Try again.");
    } finally { run(now => new Set([...now].filter(one => one !== key))); }
    return true;
  }
  async function change(at: string, own: string, input: Write, done?: () => void, unsure?: () => boolean) {
    const ran = await act(at, own, async api => {
      let outcome;
      if (own === "delete") leaving.add(at);
      try { outcome = await api.write(input); } catch (error) {
        if (input.method !== "POST") throw error;
        // The answer was lost, perhaps not the comment. Show the current list before another attempt.
        // After a passed deadline the conversation is already reading it again.
        if (!api.closed) {
          revision.current++;
          await draw(api).catch(() => {});
        }
        if (api.signedOut) throw error;
        // The field that still holds these words carries the warning. Without one it stands next to the comment.
        return unsure?.() ? undefined : maybeSaved(tr);
      }
      if (outcome === "name") return tr ? "Görünen adını kontrol et." : "Check your display name.";
      if (outcome === "wait") return tr ? "Bir dakika bekleyip yeniden dene." : "Wait a minute, then try again.";
      if (outcome === "done" && input.method === "PUT" && input.report) return tr ? "Bildirim gönderildi." : "Report sent.";
      revision.current++;
      // A like changes one number that is known here. The list needs no new read for it.
      if (outcome === "done" && "like" in input && input.like) return display(shown => likedBy(shown,input.id,input.method === "PUT"));
      if (outcome === "done") done?.();
      try { await draw(api); } catch (error) {
        // The answer to the action is known and is told, whatever became of the list. Only an ended session says more.
        if (api.signedOut) throw error;
        if (outcome === "done") {
          // The form in use left with the saved words, and no list came to take the keyboard.
          if (idle()) inside.current?.focus();
          return saved;
        }
      }
      if (idle()) {
        if (input.method === "POST" && outcome === "done") focusLatest(at);
        // A removed comment with replies keeps its place, and so does the keyboard.
        else if (outcome === "gone" || !("like" in input && input.like)) (part("comment-" + at) ?? inside.current)?.focus();
      }
      if (outcome === "gone" && !(own === "like" && leaving.has(at))) return at ? gone :
        tr ? "Bu ürün artık yorum almıyor." : "This product no longer takes comments.";
    });
    if (ran) written.dispatchEvent(new CustomEvent(product,{ detail:client }));
  }
  function post(parent: string, text: string, name: string) {
    const draft = draftOf(parent);
    void change(parent, "post", { method:"POST", body:{ text, name, parent:parent || undefined } }, () => {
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
    const list = parent ? part("replies-" + parent) : inside.current;
    list?.querySelector<HTMLElement>(":scope > article")?.focus();
  }
  function expand(key: string, pages: number, own = "open") {
    void act(key, own, async api => {
      const before = open.current.get(key);
      open.current.set(key,{ ...before, pages });
      revision.current++;
      let missing;
      try { missing = await draw(api,[key]); } catch (error) {
        if (open.current.has(key)) before ? open.current.set(key,before) : open.current.delete(key);
        throw error;
      }
      if (!missing?.includes(key)) {
        // The button leaves with the last page. Go on from the first comment it brought.
        const next = before?.last && idle() && part("comment-" + before.last)?.nextElementSibling;
        if (next instanceof HTMLElement) next.focus();
        return;
      }
      revision.current++;
      // The comment is known to be gone, whatever becomes of the list. Only an ended session says more.
      try { await draw(api); } catch (error) { if (api.signedOut) throw error; }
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
  // The heading counts the comments that were read. A removed one only keeps the place of its replies.
  const read = branches[root]?.items.filter(item => item.text !== null).length;
  // The number stays in the heading while the list is read again.
  useEffect(() => { if (branches[root]) tell(read ? read + (branches[root].more ? "+" : "") : undefined); }, [read, branches[root]?.more]);
  const wait = (at: string, own: string): Wait => ({ tr, own, sending:running.has(own + at) ? own : undefined });
  const nameOf = (item: Comment) => item.text === null ? tr ? "Silinmiş yorum" : "Removed comment" :
    "name" in item ? item.name : tr ? "Anonim" : "Anonymous";

  // The comment under a reply can leave while the reply is being written. The words then move to the top.
  const adrift = member && replying && drafts.get(slot(replying))?.text &&
    !Object.values(branches).some(({ items }) => items.some(item => item.id === replying)) ? replying : undefined;
  // The line above a reply that lost its comment already says so. The same news from sending that reply is dropped before it shows.
  const twice = (one: typeof notes[number]) => one.text === gone && one.from === adrift;
  useLayoutEffect(() => { if (notes.some(twice)) notice(now => now.filter(one => !twice(one))); }, [notes, adrift]);
  const answer = (at: string) => notes.filter(one => one.at === at).map(one => <p key={(one.own ?? "") + one.from} role="status">{one.text}</p>);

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
            {!removed && "liked" in item && <Send {...wait(id,"like")} type="button" aria-pressed={item.liked} onClick={() =>
              void change(id, "like", { method:item.liked ? "DELETE" : "PUT", id, like:true })}>
              {item.liked ? tr ? "Beğeniyi geri al" : "Unlike" : tr ? "Beğen" : "Like"}</Send>}
            {!removed && member && <button type="button" aria-expanded={replying === id} onClick={() => {
              due.current = { at:id, field:"text", back:false };
              // The field that opens with the marked words takes the warning over from the line next to the comment.
              const waiting = drafts.get(slot(id));
              if (waiting && warns(waiting)) notice(now => now.filter(one => one.from !== id || one.text !== maybeSaved(tr)));
              reply(replying === id ? undefined : id);
            }}>
              {tr ? "Yanıtla" : "Reply"}</button>}
            {(shown || item.replies > 0) && <Send {...wait(id,"open")} type="button" aria-expanded={shown}
              aria-controls={shown ? "replies-" + id : undefined} onClick={() => shown ? fold(id) : expand(id,1)}>
              {shown ? tr ? "Yanıtları gizle" : "Hide replies" : tr ? "Yanıtları göster" : "Show replies"} ({item.replies})</Send>}
            {!removed && "mine" in item && (item.mine ? <Send {...wait(id,"delete")} type="button" data-final aria-label={tr ? "Yorumu sil" : "Delete comment"}
              onClick={() => {
                if (!running.has("delete" + id) && window.confirm(tr ? "Yorum silinsin mi? Geri alınamaz." : "Delete this comment? This cannot be undone."))
                  void change(id, "delete", { method:"DELETE", id, like:false });
              }}>{tr ? "Sil" : "Delete"}</Send> :
              <Send {...wait(id,"report")} type="button" aria-label={tr ? "Yorumu bildir" : "Report comment"}
                onClick={() => void change(id, "report", { method:"PUT", id, like:false, report:true })}>{tr ? "Bildir" : "Report"}</Send>)}
          </div>
          {member && replying === id && <Composer at={id} claim={claim} reply myName={member.myName} draft={draftOf(id)} send={wait(id,"post")} tr={tr}
            submit={(text,name) => post(id,text,name)} cancel={() => {
              reply(undefined);
              part("comment-" + id)?.focus();
            }}/>}
          {answer(id)}
          {shown && <div className={c.replies} id={"replies-" + id} role="group" data-deep={depth >= deepest || undefined}
            aria-label={(tr ? "Yanıtlar · " : "Replies · ") + nameOf(item)}>{level(id,depth+1,item)}</div>}
        </article>;
      })}
      {branch.more && <Send {...wait(key,"older")} type="button" className={c.older} onClick={() => expand(key,Math.floor(branch.items.length/pageSize)+1,"older")}>
        {key ? tr ? "Daha fazla yanıt" : "More replies" : tr ? "Eski yorumlar" : "Older comments"}</Send>}
    </>;
  }

  return <>
    {!branches[root] && !notes.length && <Pending tr={tr} compact/>}
    {branches[root] && !branches[root].items.length && <p>{tr ? "Henüz yorum yok." : "No comments yet."}</p>}
    {branches[root] && !member && <a href={tr ? "/tr/login" : "/en/login"}>{tr ? "Yorum yapmak için giriş yap" : "Sign in to comment"}</a>}
    {member && <Composer key={sent} at={root} claim={claim} myName={member.myName} draft={draftOf(root)} send={wait(root,"post")} tr={tr} submit={(text,name) => post(root,text,name)}/>}
    {answer(root)}
    {adrift && <>
      <p role="status">{tr ? "Bu yorum artık yok. Yazdığın yanıt duruyor." : "This comment is gone. Your reply is still here."}</p>
      <Composer key={adrift} at={adrift} claim={claim} reply myName={member!.myName} draft={draftOf(adrift)} send={wait(adrift,"post")} tr={tr}
        submit={(text,name) => post(adrift,text,name)} cancel={() => { drafts.delete(slot(adrift)); reply(undefined); inside.current?.focus(); }}/>
    </>}
    {!branches[root] && !!notes.length && <div className={c.ways}>
      {notes.some(one => one.signIn) && <a href={tr ? "/tr/login" : "/en/login"}>{tr ? "Yeniden giriş yap" : "Sign in again"}</a>}
      {/* Starts over from the first page. A reply in progress waits under its comment. */}
      <button type="button" onClick={() => {
        open.current = new Map([[root,{ pages:1 }]]);
        reply(undefined);
        due.current = undefined;
        inside.current?.focus();
        // The account has to say anew who reads: it did not answer, or its login has ended.
        if (reader.login === undefined || notes.some(one => one.signIn)) reader.renew();
        retry(value => value + 1);
      }}>
        {tr ? "Yorumları yeniden aç" : "Reopen comments"}</button>
    </div>}
    {level(root,0)}
  </>;
}
