import "server-only";

/** 名刺1枚分の読み取り規則。1枚ずつの読み取りと、まとめて読み取りの両方で使う。 */
export const cardFieldRules = [
  "・name: 人の氏名（いちばん大きく書かれていることが多い。姓と名の間は半角スペース1つ）。会社名や役職は入れない。",
  "・nameKana: 氏名の読み（ふりがな・ローマ字表記があればそのまま）。",
  "・company: 会社・団体・学校名。department: 部署。title: 役職。",
  "・phone: 固定電話（TEL・電話・℡・代表など）。mobile: 携帯（090/080/070 など、Mobile・携帯）。fax: FAX。番号は数字とハイフンだけにし、全角は半角にする。",
  "・email, website, postalCode（〒の後の数字）, address（都道府県から）。",
  "書かれていない項目は空文字。推測で補ったり、別の項目の文字を入れたりしない。",
];

export const allowedCardImageTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/heic"]);

type GeminiInput = { key: string; image: File; prompt: string; schema: unknown; attemptMs: number; totalMs: number };
export type GeminiOutcome = { text: string; model: string } | { text: null; failures: string[] };

/** 画像と指示を Gemini に送り、JSON の文字列を受け取る。 */
export async function askGeminiAboutImage({ key, image, prompt, schema, attemptMs, totalMs }: GeminiInput): Promise<GeminiOutcome> {
  // 精度優先で Flash を先に使い、無料枠の上限や未提供なら Flash-Lite に切り替える。
  const models = [...new Set([process.env.GEMINI_MODEL, "gemini-flash-latest", "gemini-flash-lite-latest"].filter(Boolean) as string[])];
  const imageData = Buffer.from(await image.arrayBuffer()).toString("base64");
  const failures: string[] = [];
  const started = Date.now();
  // 考える時間（thinking）を最小にして速く返させる。モデルごとに書き方が違うので、400 なら次の書き方で試す。
  const thinkingVariants: Array<Record<string, unknown> | undefined> = [{ thinkingLevel: "minimal" }, { thinkingBudget: 0 }, undefined];
  for (const model of models) {
    for (const thinking of thinkingVariants) {
      const remaining = totalMs - (Date.now() - started);
      if (remaining < 5_000) return { text: null, failures };
      const generationConfig = { temperature: 0, responseMimeType: "application/json", responseSchema: schema, ...(thinking ? { thinkingConfig: thinking } : {}) };
      let response: Response;
      try {
        response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, signal: AbortSignal.timeout(Math.min(attemptMs, remaining)),
          body: JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: image.type, data: imageData } }, { text: prompt }] }], generationConfig }),
        });
      } catch (cause) {
        failures.push(`${model}:${cause instanceof Error ? cause.name : "error"}`);
        break; // 時間切れ・通信エラーは次のモデルへ
      }
      if (!response.ok) {
        failures.push(`${model}:${response.status}`);
        if (response.status === 400) continue; // 設定の書き方違い → 次の書き方
        break;
      }
      const data = await response.json();
      const text = data.candidates?.[0]?.content?.parts?.find((part: { text?: string; thought?: boolean }) => typeof part.text === "string" && !part.thought)?.text;
      if (text) return { text, model };
      failures.push(`${model}:empty`);
      break;
    }
  }
  return { text: null, failures };
}
