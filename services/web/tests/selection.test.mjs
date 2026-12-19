import { test } from "node:test";
import assert from "node:assert/strict";
import { selection, distinguishTab } from "../app/selection.ts";

function memory(entries = []) {
  const map = new Map(entries);
  return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) };
}
test("a sixth product cannot replace the first five without a choice", () => {
  const storage = memory();
  const tab = selection(storage);
  const ids = ["a","b","c","d","e"];
  tab.save(ids);
  assert.throws(() => tab.save([...ids,"f"]));
  assert.throws(() => tab.save(["a","a"]));
  assert.throws(() => tab.save(["a","../b"]));
  assert.deepEqual(selection(storage).read(),ids);
  tab.save(ids.with(2,"f"));
  assert.deepEqual(tab.read(),["a","b","f","d","e"]);
});
test("a copied tab gets an independent ID without exchanging products", () => {
  const a = memory(), sent = [];
  const left = { postMessage(v) { sent.push(v); } };
  distinguishTab(a,left);
  selection(a).save(["model-a","model-b"]);
  const b = memory(a.map);
  left.postMessage = v => { sent.push(v); right.onmessage({data:v}); };
  const right = {postMessage(v) { sent.push(v); left.onmessage({data:v}); }};
  distinguishTab(b,right);
  assert.notEqual(a.getItem("catalog.tab"),b.getItem("catalog.tab"));
  assert.deepEqual(selection(b).read(),selection(a).read());
  selection(b).save(["model-c"]);
  assert.equal(selection(a).read().length,2);
  assert.equal(JSON.stringify(sent).includes("model-"),false);
});
test("broken or unavailable storage keeps private data out of the selection", () => {
  const broken = selection({getItem: () => '["/account"]',setItem: () => {throw new Error("blocked");}});
  assert.deepEqual(broken.read(),[]);
  assert.deepEqual(broken.save(["model"]),["model"]);
});
