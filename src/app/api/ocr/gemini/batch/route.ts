import { assertSameOrigin, requireMember } from "@/lib/server-auth";
import { parseBatchCards } from "@/lib/batch-cards";
import { geminiFields } from "@/lib/gemini-ocr";
import { allowedCardImageTypes, askGeminiAboutImage, cardFieldRules } from "@/lib/gemini-server";

const limit = new Map<string, number[]>();
const MAX_BYTES = 4.3 * 1024 * 1024;

export const maxDuration = 120;

const prompt = [
  "これは日本の名刺を何枚か並べて撮った写真です。写っている名刺を1枚ずつ全部見つけ、それぞれの文字を一文字ずつ正確に読み取ってください。",
  "・cards: 名刺1枚につき1つ。上から下、左から右の順。名刺でないもの（机・手・スマホなど）は入れない。名刺が無ければ空の配列。",
  "・box_2d: その名刺の紙の外枠の位置。[ymin, xmin, ymax, xmax] の順で、写真全体を0〜1000とした整数。",
  "・rotation: その名刺の文字を正しい向きにするために、時計回りに回す角度。0・90・180・270 のどれか。",
  "・隣の名刺の文字を混ぜない。",
  ...cardFieldRules,
].join("\n");

// 枚数の上限などの細かい条件は、AI側で断られることがあるため書かず、受け取ったあとに parseBatchCards で確かめる。
const schema = {
  type: "OBJECT",
  properties: {
    cards: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { box_2d: { type: "ARRAY", items: { type: "INTEGER" } }, rotation: { type: "INTEGER" }, ...Object.fromEntries(geminiFields.map((field) => [field, { type: "STRING" }])) },
        required: ["box_2d", "rotation", ...geminiFields],
      },
    },
  },
  required: ["cards"],
};

/** 1枚の写真に写った何枚もの名刺を、位置つきで読み取る。画像は保存しない。 */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const { member } = await requireMember(request);
    const now = Date.now();
    for (const [id, times] of limit) if (times.every((time) => time <= now - 60_000)) limit.delete(id);
    const times = (limit.get(member.id) ?? []).filter((time) => time > now - 60_000);
    const isLeader = member.access_role === "owner" || member.access_role === "admin" || member.is_admin === true;
    if (times.length >= (isLeader ? 12 : 6)) return Response.json({ error: "rate_limited", message: "短い時間に続けて読み取りすぎました。1分ほど待ってから、もう一度読んでください。" }, { status: 429 });
    times.push(now); limit.set(member.id, times);

    const form = await request.formData().catch(() => null);
    const images = form?.getAll("image") ?? [];
    const image = images[0];
    if (images.length !== 1 || !(image instanceof File) || !allowedCardImageTypes.has(image.type) || image.size === 0 || image.size > MAX_BYTES) {
      return Response.json({ error: "invalid_input", message: "この写真は読み取れない形式か、大きすぎます。" }, { status: 400 });
    }
    const key = process.env.GEMINI_API_KEY;
    if (!key) return Response.json({ error: "not_configured", message: "名刺読み取りAIが設定されていません。管理者に連絡してください。" }, { status: 503 });
    const outcome = await askGeminiAboutImage({ key, image, prompt, schema, attemptMs: 55_000, totalMs: 110_000 });
    if (outcome.text === null) {
      const busy = outcome.failures.some((failure) => failure.endsWith(":429"));
      return Response.json({ error: "gemini_failed", detail: outcome.failures.join(","), message: busy ? "AIの無料枠の上限に当たりました。少し待ってから、もう一度読んでください。" : "AIが読み取れませんでした。もう一度読んでください。" }, { status: 502 });
    }
    return Response.json({ cards: parseBatchCards(JSON.parse(outcome.text)).map(({ box, rotation, fields }) => ({ ...fields, box: box ? [box.top, box.left, box.bottom, box.right] : null, rotation })), model: outcome.model });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json({ error: "gemini_failed", detail: error instanceof Error ? error.name : "unknown", message: "AIの返事を読み取れませんでした。もう一度読んでください。" }, { status: 502 });
  }
}
