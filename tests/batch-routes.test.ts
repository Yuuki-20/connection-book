import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ requireMember: vi.fn(), driveGet: vi.fn(), upload: vi.fn() }));
vi.mock("@/lib/server-auth", () => ({ assertSameOrigin: vi.fn(), requireMember: mocks.requireMember }));
vi.mock("@/lib/google", () => ({
  DRIVE_FILE_SCOPE: "drive", isGoogleConnectionScopeMissing: (scopes: string[], scope: string) => !scopes.includes(scope), isLegacyGoogleConfigured: () => false,
  organizationDrive: () => ({ files: { get: mocks.driveGet } }), googleDrive: vi.fn(), uploadBusinessCardToOrganizationDrive: mocks.upload, uploadBusinessCard: vi.fn(), createGoogleContact: vi.fn(), findGoogleContactByEmail: vi.fn(),
}));
vi.mock("@/lib/google-token-crypto", () => ({ decryptGoogleToken: () => "token" }));
import { POST as readBatch } from "../src/app/api/ocr/gemini/batch/route";
import { GET as cardImage } from "../src/app/api/contacts/card-image/route";
import { POST as register } from "../src/app/api/contacts/register/route";
import { geminiFields } from "../src/lib/gemini-ocr";

const uuid = "4b83d4a9-f7d3-43ad-ae39-7735f8de7549", other = "e249f0ee-e21a-49fe-b889-97203c38b450";
type Call = { table: string; op: string; values?: unknown; filters: Record<string, unknown> };

/** Supabase の代わり。表ごとに決めた1行を返し、何を更新したかを記録する。 */
function fakeSupabase(rows: Record<string, unknown>) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const call: Call = { table, op: "select", filters: {} };
    calls.push(call);
    const result = { data: rows[table] ?? null, error: null };
    const query: Record<string, unknown> = { then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve) };
    for (const name of ["select", "order", "limit"]) query[name] = () => query;
    for (const name of ["update", "insert"]) query[name] = (values: unknown) => { call.op = name; call.values = values; return query; };
    query.eq = (key: string, value: unknown) => { call.filters[key] = value; return query; };
    query.maybeSingle = query.single = async () => result;
    return query;
  };
  return { calls, client: { from, rpc: async () => ({ data: uuid, error: null }) } };
}
let memberNumber = 0;
const member = (extra = {}) => ({ id: `member-${++memberNumber}`, club_id: "club", role: "", access_role: "member", library_access: false, ...extra });
const connected = { encrypted_refresh_token: "x", status: "active", scopes: ["drive"] };

beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("GEMINI_API_KEY", "test-key"); vi.stubEnv("GEMINI_MODEL", ""); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("まとめ読みAPI", () => {
  const post = (size = 10, type = "image/jpeg") => { const form = new FormData(); form.set("image", new File([new Uint8Array(size)], "a.jpg", { type })); return readBatch(new Request("https://app.example.jp/api/ocr/gemini/batch", { method: "POST", body: form })); };
  const answer = (cards: unknown[]) => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ cards }) }] } }] });
  const card = { ...Object.fromEntries(geminiFields.map((key) => [key, ""])), name: "架空 太郎", box_2d: [0, 0, 300, 400], rotation: 0 };
  beforeEach(() => { mocks.requireMember.mockResolvedValue({ member: member() }); });

  it("未ログインは断る", async () => { mocks.requireMember.mockImplementation(async () => { throw Response.json({}, { status: 401 }); }); expect((await post()).status).toBe(401); });
  it("大きすぎる写真と、画像でないものを断る", async () => { expect((await post(4.4 * 1024 * 1024)).status).toBe(400); expect((await post(10, "text/plain")).status).toBe(400); });
  it("鍵がなければ未設定と返す", async () => { vi.stubEnv("GEMINI_API_KEY", ""); expect((await post()).status).toBe(503); });
  it("読み取った名刺を返す", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer([card, { ...card, name: "見本 花子", box_2d: [500, 0, 800, 400] }])));
    const body = await (await post()).json();
    expect(body.cards.map((entry: { name: string }) => entry.name)).toEqual(["架空 太郎", "見本 花子"]);
    expect(body.cards[1].box).toEqual([500, 0, 800, 400]);
  });
  it("上限に当たったら次のモデルで読む", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("", { status: 429 })).mockResolvedValueOnce(answer([card]));
    vi.stubGlobal("fetch", fetchMock);
    expect((await (await post()).json()).model).toBe("gemini-flash-lite-latest");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("どちらも上限なら、待つように伝え、鍵は出さない", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response("", { status: 429 })));
    const response = await post(), text = await response.text();
    expect(response.status).toBe(502); expect(text).toContain("無料枠の上限"); expect(text).not.toContain("test-key");
  });
  it("続けて読みすぎたら止める", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => answer([])));
    mocks.requireMember.mockResolvedValue({ member: member() });
    const statuses = []; for (let i = 0; i < 7; i++) statuses.push((await post()).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 429]);
  });
});

describe("名刺画像API", () => {
  const get = (id = uuid) => cardImage(new Request(`https://app.example.jp/api/contacts/card-image?id=${id}`));
  const setup = (rows: Record<string, unknown>, who = member()) => { const db = fakeSupabase(rows); mocks.requireMember.mockResolvedValue({ member: who, supabase: db.client }); return db; };
  const card = { contact_id: other, image_google_file_id: "file" };

  it("自分の団体の名刺だけを探し、無ければ404", async () => { const db = setup({}); expect((await get()).status).toBe(404); expect(db.calls[0].filters).toEqual({ club_id: "club", id: uuid }); });
  it("連絡先を見られない人には出さない", async () => { setup({ business_cards: card, contacts: { id: other, created_by: "someone" }, organization_google_connections: connected }); expect((await get()).status).toBe(403); expect(mocks.driveGet).not.toHaveBeenCalled(); });
  it("登録した本人には画像を返す", async () => {
    const who = member(); setup({ business_cards: card, contacts: { id: other, created_by: who.id }, organization_google_connections: connected }, who);
    mocks.driveGet.mockResolvedValueOnce({ data: { mimeType: "image/jpeg", size: "3" } }).mockResolvedValueOnce({ data: new Uint8Array([1, 2, 3]).buffer });
    const response = await get();
    expect(response.status).toBe(200); expect(response.headers.get("content-type")).toBe("image/jpeg"); expect(response.headers.get("cache-control")).toContain("no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });
  it("画像以外のファイルは返さない", async () => { const who = member(); setup({ business_cards: card, contacts: { id: other, created_by: who.id }, organization_google_connections: connected }, who); mocks.driveGet.mockResolvedValueOnce({ data: { mimeType: "text/html", size: "3" } }); expect((await get()).status).toBe(415); });
  it("画像を保存していない名刺は404", async () => { const who = member(); setup({ business_cards: { ...card, image_google_file_id: null }, contacts: { id: other, created_by: who.id } }, who); expect((await get()).status).toBe(404); });
});

describe("名刺の登録", () => {
  it("画像の記録は、今回足した名刺の1行だけに付ける（同じ人の前の名刺を書き換えない）", async () => {
    const db = fakeSupabase({ business_cards: { id: "new-card" }, organization_google_connections: connected, contacts: { email: "", classification: "undecided" } });
    mocks.requireMember.mockResolvedValue({ member: member(), supabase: db.client });
    mocks.upload.mockResolvedValue({ data: { id: "file-2", name: "card.jpg", webViewLink: "https://drive.example/file-2" } });
    const form = new FormData();
    form.set("image", new File([new Uint8Array(3)], "card.jpg", { type: "image/jpeg" }));
    form.set("metadata", JSON.stringify({ contact: { name: "架空 太郎", company: "", role: "", email: "", phone: "", address: "", website: "", notes: "" }, classification: "undecided", eventId: null, rawText: "", ocrCorrected: false, imageSha256: "a".repeat(64), quickMode: true, merge: { targetContactId: uuid, mode: "append" } }));
    const response = await register(new Request("https://app.example.jp/api/contacts/register", { method: "POST", body: form }));
    expect(response.status).toBe(201); expect((await response.json()).statuses.drive).toBe("uploaded");
    const updates = db.calls.filter((call) => call.table === "business_cards" && call.op === "update");
    expect(updates.length).toBeGreaterThan(0);
    for (const update of updates) expect(update.filters).toEqual({ club_id: "club", id: "new-card" });
    expect(updates.at(-1)?.values).toEqual({ image_google_file_id: "file-2", drive_status: "uploaded" });
  });
});
