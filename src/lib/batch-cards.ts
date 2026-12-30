import { contactSchema, type ContactInput } from "@/lib/domain";
import { geminiFields, geminiToOcrResult, parseGeminiFields, type GeminiFields } from "@/lib/gemini-ocr";

/** 写真の中の名刺の位置。左上が 0、右下が 1000。 */
export type CardBox = { top: number; left: number; bottom: number; right: number };
export type CardRotation = 0 | 90 | 180 | 270;
export type BatchCard = { box: CardBox | null; rotation: CardRotation; fields: GeminiFields };

export const MAX_CARDS_PER_PHOTO = 20;
const MIN_SIDE = 20; // 写真の一辺の2%より小さい箱は名刺ではない

/** Gemini の返事を検証して整える。文字が読めていれば、位置がおかしくても捨てずに残す。 */
export function parseBatchCards(value: unknown): BatchCard[] {
  const list = value && typeof value === "object" ? (value as { cards?: unknown }).cards : undefined;
  if (!Array.isArray(list)) throw new Error("Invalid response");
  const cards: BatchCard[] = [];
  for (const item of list) {
    let fields: GeminiFields;
    try { fields = parseGeminiFields(item); } catch { continue; }
    const record = item as Record<string, unknown>;
    cards.push({ box: parseBox(record.box_2d ?? record.box), rotation: parseRotation(record.rotation), fields });
  }
  return removeOverlaps(cards).slice(0, MAX_CARDS_PER_PHOTO);
}

function parseBox(value: unknown): CardBox | null {
  if (!Array.isArray(value) || value.length !== 4 || value.some((n) => typeof n !== "number" || !Number.isFinite(n))) return null;
  const [y1, x1, y2, x2] = (value as number[]).map((n) => Math.min(1000, Math.max(0, n)));
  const box = { top: Math.min(y1, y2), left: Math.min(x1, x2), bottom: Math.max(y1, y2), right: Math.max(x1, x2) };
  return box.bottom - box.top < MIN_SIDE || box.right - box.left < MIN_SIDE ? null : box;
}

function parseRotation(value: unknown): CardRotation {
  return value === 90 || value === 180 || value === 270 ? value : 0;
}

const filled = (card: BatchCard) => geminiFields.filter((key) => card.fields[key].trim()).length;

export function overlapRatio(a: CardBox, b: CardBox) {
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  if (height <= 0 || width <= 0) return 0;
  const area = (box: CardBox) => (box.bottom - box.top) * (box.right - box.left);
  return (height * width) / (area(a) + area(b) - height * width);
}

/** 同じ名刺を2回数えてしまったときは、多く読めているほうだけ残す。 */
function removeOverlaps(cards: BatchCard[]) {
  const kept: BatchCard[] = [];
  for (const card of cards) {
    const index = kept.findIndex((other) => card.box && other.box && overlapRatio(card.box, other.box) > 0.7);
    if (index < 0) kept.push(card);
    else if (filled(card) > filled(kept[index])) kept[index] = card;
  }
  return kept;
}

/** URLの判定はブラウザとサーバーで甘さが違う（空白入りの住所を通すブラウザがある）ため、形も確かめる。 */
export function isUsableWebsite(value: string) {
  return value === "" || (/^https?:\/\/[^\s/?#]+\.[^\s/?#]+(?:[/?#]\S*)?$/i.test(value) && contactSchema.shape.website.safeParse(value).success);
}

/** 読み取った文字を、そのまま保存できる形の人物情報にする。保存できない値は捨てずにメモへ移す。 */
export function buildBatchContact(fields: GeminiFields): ContactInput {
  const result = geminiToOcrResult(fields);
  const notes = [result.fields.notes ?? ""];
  const cut = (value: string | undefined, max: number) => (value ?? "").trim().slice(0, max);

  const rawWebsite = (result.fields.website ?? "").trim();
  const withScheme = rawWebsite && !/^https?:\/\//i.test(rawWebsite) ? `https://${rawWebsite}` : rawWebsite;
  const website = isUsableWebsite(withScheme) ? withScheme : "";
  if (rawWebsite && !website) notes.push(`Web: ${rawWebsite}`);

  const candidate = result.emailCandidates[0]?.value ?? "";
  const checked = contactSchema.shape.email.safeParse(candidate);
  const email = checked.success ? checked.data : "";
  if (!email && fields.email.trim()) notes.push(`メール（読み取り）: ${fields.email.trim()}`);

  return {
    name: cut(result.fields.name, 120), company: cut(result.fields.company, 200), role: cut(result.fields.role, 120),
    email, phone: cut(result.fields.phone, 40), address: cut(result.fields.address, 400), website,
    notes: cut(notes.filter(Boolean).join("\n"), 3000),
  };
}
