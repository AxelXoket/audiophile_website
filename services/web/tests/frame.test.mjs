import assert from "node:assert/strict";
import { test } from "node:test";
import { frameGeometry, frameSize, subjectSize } from "../app/frame.ts";

const id = "9".repeat(64);
function fixture(w,h,contour) {
  return { original:{width:w,height:h,sha256:id},mask:{originalSha256:id,contours:[contour]} };
}
for (const [width,height] of [[1900,1200],[1200,1900],[960,960]]) {
  test("frame preserves aspect and center for " + width + "x" + height, () => {
    const left = 28, top = 42;
    const result = frameGeometry(fixture(width + 93,height + 65,[
      left,top, left+width,top, left+width,top+height, left,top+height
    ]));
    const {scale,x,y} = result;
    assert.equal(Math.round(Math.max(width,height) * scale),subjectSize);
    assert.equal(Math.round(x + (left + width/2)*scale),frameSize/2);
    assert.equal(Math.round(y + (top + height/2)*scale),frameSize/2);
    assert.ok(scale <= 2);
  });
}
test("frame needs matching evidence and a bounded nonempty subject", () => {
  const exact = fixture(1920,1080,[0,0,860,0,860,700]);
  assert.equal(frameGeometry(exact).scale,2);
  assert.equal(frameGeometry({...exact, mask:null}),null);
  assert.equal(frameGeometry({...exact, mask:{ ...exact.mask,originalSha256:"a".repeat(64)}}),null);
  for (const outline of [[0,0,859,0,859,700],[0,0,1921,0,860,700],[0,0,999,0,999,0],
    [0,0,1920,0,1080],[0,-1,1080,0,1080,700]]) {
    assert.equal(frameGeometry(fixture(1920,1080,outline)),null);
  }
});
