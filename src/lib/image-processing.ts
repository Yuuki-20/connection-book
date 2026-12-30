export type NormalizedRect = { x: number; y: number; width: number; height: number };

function canvasToBlob(canvas: HTMLCanvasElement, type = "image/jpeg", quality = 0.94) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("画像を生成できませんでした")), type, quality));
}

type DecodedImage = {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
};

async function orientedBitmap(source: Blob): Promise<DecodedImage> {
  // Pixel Ultra HDR / large camera JPEGs can leave createImageBitmap pending on
  // some Android Chrome versions. HTMLImageElement decoding is more reliable,
  // and current mobile browsers apply EXIF orientation before canvas drawing.
  const url = URL.createObjectURL(source);
  const image = new Image();
  image.decoding = "async";
  image.src = url;
  try {
    await Promise.race([
      image.decode(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("画像の読み込みがタイムアウトしました")), 20_000)),
    ]);
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      close: () => URL.revokeObjectURL(url),
    };
  } catch (cause) {
    URL.revokeObjectURL(url);
    throw cause;
  }
}

// Gemini 用：色はそのまま、長辺 2000px までに縮めて JPEG にする（HEIC などもブラウザで読めればここで JPEG になる）。
export async function prepareColorImage(source: Blob) {
  const bitmap = await orientedBitmap(source);
  const longSide = Math.max(bitmap.width, bitmap.height);
  const scale = Math.min(1, 2000 / longSide);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("画像処理を初期化できませんでした");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap.source, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvasToBlob(canvas, "image/jpeg", 0.92);
}

export async function preprocessBusinessCardImage(source: Blob) {
  const bitmap = await orientedBitmap(source);
  const minimumLongSide = 1800;
  const maximumLongSide = 2800;
  const longSide = Math.max(bitmap.width, bitmap.height);
  const scale = Math.min(maximumLongSide / longSide, Math.max(1, minimumLongSide / longSide));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("画像処理を初期化できませんでした");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap.source, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  // Gentle grayscale and contrast enhancement; avoid thresholding that crushes thin glyphs.
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  for (let index = 0; index < pixels.data.length; index += 4) {
    const gray = 0.2126 * pixels.data[index] + 0.7152 * pixels.data[index + 1] + 0.0722 * pixels.data[index + 2];
    const enhanced = Math.max(0, Math.min(255, (gray - 128) * 1.16 + 128));
    pixels.data[index] = enhanced;
    pixels.data[index + 1] = enhanced;
    pixels.data[index + 2] = enhanced;
  }
  context.putImageData(pixels, 0, 0);
  return canvasToBlob(canvas);
}

export async function rotateImage(source: Blob, clockwiseDegrees: 90 | -90) {
  const bitmap = await orientedBitmap(source);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.height;
  canvas.height = bitmap.width;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("画像回転を初期化できませんでした");
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate(clockwiseDegrees * Math.PI / 180);
  context.drawImage(bitmap.source, -bitmap.width / 2, -bitmap.height / 2);
  bitmap.close();
  return canvasToBlob(canvas);
}

export async function cropImageRegion(source: Blob, region: NormalizedRect) {
  const bitmap = await orientedBitmap(source);
  const sourceX = Math.max(0, Math.round(region.x * bitmap.width));
  const sourceY = Math.max(0, Math.round(region.y * bitmap.height));
  const sourceWidth = Math.max(1, Math.min(bitmap.width - sourceX, Math.round(region.width * bitmap.width)));
  const sourceHeight = Math.max(1, Math.min(bitmap.height - sourceY, Math.round(region.height * bitmap.height)));
  const scale = Math.min(3, Math.max(1, 1800 / Math.max(sourceWidth, sourceHeight)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sourceWidth * scale);
  canvas.height = Math.round(sourceHeight * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("範囲切り抜きを初期化できませんでした");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap.source, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return preprocessBusinessCardImage(await canvasToBlob(canvas));
}

/** まとめ読み用：長辺 3200px まで、必ず 4MB 以下にする（サーバーが受け取れる大きさに上限があるため）。 */
export async function prepareBatchImage(source: Blob) {
  const bitmap = await orientedBitmap(source);
  try {
    for (const [maxSide, quality] of [[3200, 0.9], [3200, 0.8], [2800, 0.8], [2400, 0.75], [2000, 0.7]] as const) {
      const blob = await drawRegion(bitmap, { x: 0, y: 0, width: bitmap.width, height: bitmap.height }, 0, maxSide, quality);
      if (blob.size <= 4 * 1024 * 1024) return blob;
    }
    throw new Error("写真が大きすぎます。撮り直してください。");
  } finally { bitmap.close(); }
}

export type PixelRect = { x: number; y: number; width: number; height: number };

/** 0〜1000 の箱を画素に直す。各辺に箱の大きさの padding 分だけ余白を足し、写真の端で止める。 */
export function boxToPixels(box: { top: number; left: number; bottom: number; right: number }, width: number, height: number, padding = 0.03): PixelRect {
  const padX = (box.right - box.left) * padding, padY = (box.bottom - box.top) * padding;
  const x = Math.round(Math.max(0, box.left - padX) / 1000 * width), y = Math.round(Math.max(0, box.top - padY) / 1000 * height);
  const right = Math.round(Math.min(1000, box.right + padX) / 1000 * width), bottom = Math.round(Math.min(1000, box.bottom + padY) / 1000 * height);
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

/** 元の写真から名刺を1枚ずつ切り抜き、向きを直す。写真の読み込みは1回だけ。 */
export async function cropCards(source: Blob, items: Array<{ box: { top: number; left: number; bottom: number; right: number } | null; rotation: 0 | 90 | 180 | 270 }>) {
  const bitmap = await orientedBitmap(source);
  try {
    const crops: Blob[] = [];
    for (const { box, rotation } of items) {
      const rect = box ? boxToPixels(box, bitmap.width, bitmap.height) : { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
      crops.push(await drawRegion(bitmap, rect, rotation, 2000, 0.9));
    }
    return crops;
  } finally { bitmap.close(); }
}

async function drawRegion(bitmap: DecodedImage, rect: PixelRect, rotation: 0 | 90 | 180 | 270, maxSide: number, quality: number) {
  const scale = Math.min(1, maxSide / Math.max(rect.width, rect.height));
  const width = Math.max(1, Math.round(rect.width * scale)), height = Math.max(1, Math.round(rect.height * scale));
  const sideways = rotation === 90 || rotation === 270;
  const canvas = document.createElement("canvas");
  canvas.width = sideways ? height : width;
  canvas.height = sideways ? width : height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("画像処理を初期化できませんでした");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate(rotation * Math.PI / 180);
  context.drawImage(bitmap.source, rect.x, rect.y, rect.width, rect.height, -width / 2, -height / 2, width, height);
  const blob = await canvasToBlob(canvas, "image/jpeg", quality);
  canvas.width = 0; canvas.height = 0; // スマホで画像のメモリが残り続けるのを防ぐ
  return blob;
}
