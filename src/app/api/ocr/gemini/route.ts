import { assertSameOrigin, requireMember } from "@/lib/server-auth";
import { geminiFields, parseGeminiFields } from "@/lib/gemini-ocr";
import { allowedCardImageTypes as allowed, askGeminiAboutImage, cardFieldRules } from "@/lib/gemini-server";

const limit = new Map<string, number[]>();

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const { member } = await requireMember(request);
    const now = Date.now();
    for (const [id, times] of limit) if (times.every((time) => time <= now - 60_000)) limit.delete(id);
    const times = (limit.get(member.id) ?? []).filter((time) => time > now - 60_000);
    // 幹部（オーナー・管理者）は名刺登録が多いので枠を広げる。
    const isLeader = member.role === "owner" || member.role === "admin" || member.is_admin === true;
    const perMinute = isLeader ? 30 : 10;
    if (times.length >= perMinute) return Response.json({ error: "rate_limited" }, { status: 429 });
    times.push(now); limit.set(member.id, times);
    let form: FormData;
    try { form = await request.formData(); } catch { return Response.json({ error: "invalid_input" }, { status: 400 }); }
    const images = form.getAll("image");
    const image = images[0];
    if (images.length !== 1 || !(image instanceof File) || !allowed.has(image.type) || image.size === 0 || image.size > 8 * 1024 * 1024 || [...form.keys()].some((key) => key !== "image")) {
      return Response.json({ error: "invalid_input" }, { status: 400 });
    }
    const key = process.env.GEMINI_API_KEY;
    if (!key) return Response.json({ error: "not_configured" }, { status: 503 });
    const prompt = ["これは日本の名刺の写真です。名刺に印刷されている文字を、一文字ずつ正確に読み取って各項目に入れてください。", ...cardFieldRules].join("\n");
    const schema = { type: "OBJECT", properties: Object.fromEntries(geminiFields.map((field) => [field, { type: "STRING" }])), required: geminiFields };
    const outcome = await askGeminiAboutImage({ key, image, prompt, schema, attemptMs: 22_000, totalMs: 50_000 });
    if (outcome.text === null) return Response.json({ error: "gemini_failed", detail: outcome.failures.join(",") }, { status: 502 });
    return Response.json({ ...parseGeminiFields(JSON.parse(outcome.text)), model: outcome.model });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json({ error: "gemini_failed", detail: error instanceof Error ? error.name : "unknown" }, { status: 502 });
  }
}
