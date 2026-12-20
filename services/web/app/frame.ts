import type { components } from "./catalog.generated";

export type ImageRecord = NonNullable<components["schemas"]["Photo"]>;
export const frameSize = 2048;
export const subjectSize = 1720;

export function frameGeometry({ original, mask }: ImageRecord) {
  if (!mask || mask.originalSha256 !== original.sha256 ||
    !Array.isArray(mask.contours) || !mask.contours.length || mask.contours.length > 32) return null;
  let left = original.width, right = 0, top = original.height, bottom = 0, count = 0;
  for (const row of mask.contours) {
    if (!Array.isArray(row) || row.length < 6 || row.length % 2 || (count += row.length) > 8192) return null;
    let area = 0;
    for (let i = 0; i < row.length; i += 2) {
      const x = row[i], y = row[i + 1], j = (i + 2) % row.length;
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || x > original.width ||
        y < 0 || y > original.height) return null;
      area += x * row[j + 1] - y * row[j];
      left = Math.min(left,x); right = Math.max(right,x);
      top = Math.min(top,y); bottom = Math.max(bottom,y);
    }
    if (!area) return null;
  }
  const scale = subjectSize / Math.max(right - left, bottom - top);
  if (scale > 2) return null;
  return { scale, x:(frameSize - scale * (right + left)) / 2, y:(frameSize - scale * (bottom + top)) / 2 };
}

// The same reviewed contour protects pale cups, dark pads and holes on either background.
export function frame(ctx: CanvasRenderingContext2D, image: HTMLImageElement, photo: ImageRecord, dark: boolean) {
  const box = frameGeometry(photo);
  if (!box || !photo.mask || image.naturalWidth !== photo.width || image.naturalHeight !== photo.height)
    throw new Error("Frame does not match the approved photo");
  ctx.save();
  try {
    ctx.fillStyle = dark ? "#000000" : "#ffffff";
    ctx.fillRect(0,0,frameSize,frameSize);
    ctx.setTransform(box.scale,0,0,box.scale,box.x,box.y);
    ctx.beginPath();
    for (const ring of photo.mask.contours) {
      ctx.moveTo(ring[0],ring[1]);
      for (let i = 2; i < ring.length; i += 2) ctx.lineTo(ring[i],ring[i+1]);
      ctx.closePath();
    }
    ctx.clip("evenodd");
    ctx.drawImage(image,0,0,photo.original.width,photo.original.height);
  } finally { ctx.restore(); }
}
