import { describe, expect, it } from "vitest";
import { buildBatchContact, isUsableWebsite, overlapRatio, parseBatchCards } from "@/lib/batch-cards";
import { geminiFields, type GeminiFields } from "@/lib/gemini-ocr";
import { quickContactSchema } from "@/lib/domain";
import { boxToPixels } from "@/lib/image-processing";

const fields = (values: Partial<GeminiFields> = {}) => ({ ...Object.fromEntries(geminiFields.map((key) => [key, ""])), ...values }) as GeminiFields;
const raw = (values: Partial<GeminiFields>, box: unknown = [0, 0, 300, 400], rotation: unknown = 0) => ({ ...fields(values), box, rotation });

describe("まとめ読みの結果の検証", () => {
  it("名刺ごとに位置・向き・文字を分けて受け取る", () => {
    const cards = parseBatchCards({ cards: [raw({ name: "架空 太郎" }), raw({ name: "見本 花子" }, [500, 0, 800, 400], 90)] });
    expect(cards.map((card) => card.fields.name)).toEqual(["架空 太郎", "見本 花子"]);
    expect(cards[1]).toMatchObject({ box: { top: 500, left: 0, bottom: 800, right: 400 }, rotation: 90 });
  });
  it("位置がおかしくても、文字が読めていれば残す", () => {
    for (const box of [undefined, [1, 2, 3], ["0", 0, 1, 1], [100, 100, 105, 500], [0, 0, Number.NaN, 5]]) expect(parseBatchCards({ cards: [raw({ name: "架空 太郎" }, box ?? null)] })[0].box).toBeNull();
  });
  it("逆さの座標と、はみ出した座標を直す", () => {
    expect(parseBatchCards({ cards: [raw({}, [900, 1200, 200, -50])] })[0].box).toEqual({ top: 200, left: 0, bottom: 900, right: 1000 });
  });
  it("知らない角度は0にする", () => { expect(parseBatchCards({ cards: [raw({}, [0, 0, 300, 400], 45)] })[0].rotation).toBe(0); });
  it("同じ名刺を2回数えたら、多く読めているほうを残す", () => {
    const cards = parseBatchCards({ cards: [raw({ name: "架空 太郎" }), raw({ name: "架空 太郎", company: "見本社" }, [5, 5, 305, 405])] });
    expect(cards).toHaveLength(1); expect(cards[0].fields.company).toBe("見本社");
  });
  it("隣り合う名刺は両方残す", () => {
    expect(parseBatchCards({ cards: [raw({ name: "A" }), raw({ name: "B" }, [0, 390, 300, 790])] })).toHaveLength(2);
    expect(overlapRatio({ top: 0, left: 0, bottom: 10, right: 10 }, { top: 20, left: 0, bottom: 30, right: 10 })).toBe(0);
  });
  it("項目が壊れたものは捨て、20枚で止め、空配列は空のまま、形が違えば失敗にする", () => {
    expect(parseBatchCards({ cards: [{ name: 1 }, null, raw({ name: "A" })] })).toHaveLength(1);
    expect(parseBatchCards({ cards: Array.from({ length: 30 }, () => raw({ name: "A" }, null)) })).toHaveLength(20);
    expect(parseBatchCards({ cards: [] })).toEqual([]);
    expect(() => parseBatchCards({})).toThrow();
  });
});

describe("保存できる形への変換", () => {
  it("http のない Web に https を付け、そのまま保存できる", () => {
    const contact = buildBatchContact(fields({ name: "架空 太郎", website: "www.example.jp", email: "Taro@Example.jp", mobile: "090-0000-0000" }));
    expect(contact).toMatchObject({ website: "https://www.example.jp", email: "taro@example.jp", phone: "090-0000-0000" });
    expect(quickContactSchema.safeParse(contact).success).toBe(true);
  });
  it("保存できない値はメモに残す", () => {
    const contact = buildBatchContact(fields({ name: "架空 太郎", website: "mogi ventures", email: "読めません" }));
    expect(contact.website).toBe(""); expect(contact.email).toBe("");
    expect(contact.notes).toContain("mogi ventures"); expect(contact.notes).toContain("読めません");
  });
  it("空白やドットの無いURLは使わない", () => {
    expect(["", "https://example.jp", "https://example.jp/a?b=c", "https://日本語.jp"].every(isUsableWebsite)).toBe(true);
    expect(["https://mogi ventures.jp", "https://mogi", "example.jp"].some(isUsableWebsite)).toBe(false);
  });
  it("長すぎる項目は、保存できる長さに切る", () => { expect(buildBatchContact(fields({ name: "あ".repeat(300) })).name).toHaveLength(120); });
});

describe("切り抜く範囲", () => {
  it("余白を足す", () => { expect(boxToPixels({ top: 200, left: 100, bottom: 400, right: 500 }, 1000, 1000, 0.05)).toEqual({ x: 80, y: 190, width: 440, height: 220 }); });
  it("写真の端で止まる", () => { expect(boxToPixels({ top: 0, left: 0, bottom: 1000, right: 1000 }, 4032, 3024)).toEqual({ x: 0, y: 0, width: 4032, height: 3024 }); });
});
