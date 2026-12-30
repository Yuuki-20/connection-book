import { z } from "zod";
import { apiError } from "@/lib/api-error";
import { DRIVE_FILE_SCOPE, googleDrive, isGoogleConnectionScopeMissing, isLegacyGoogleConfigured, organizationDrive } from "@/lib/google";
import { decryptGoogleToken } from "@/lib/google-token-crypto";
import { canViewContactDetails } from "@/lib/membership";
import { requireMember } from "@/lib/server-auth";

const allowed = new Set(["image/jpeg", "image/png", "image/webp", "image/heic"]);
const MAX_BYTES = 4.3 * 1024 * 1024;

/** 部のドライブに保存した名刺画像を、連絡先を見られる人にだけ返す。 */
export async function GET(request: Request) {
  try {
    const { member, supabase } = await requireMember(request);
    const id = z.string().uuid().safeParse(new URL(request.url).searchParams.get("id"));
    if (!id.success) return fail("invalid_input", "名刺画像の指定が正しくありません。", 400);
    const card = await supabase.from("business_cards").select("contact_id,image_google_file_id").eq("club_id", member.club_id).eq("id", id.data).maybeSingle();
    if (card.error) throw card.error;
    if (!card.data) return fail("not_found", "名刺画像が見つかりません。", 404);
    const contact = await supabase.from("contacts").select("id,created_by").eq("club_id", member.club_id).eq("id", card.data.contact_id).maybeSingle();
    if (contact.error) throw contact.error;
    if (!contact.data) return fail("not_found", "名刺画像が見つかりません。", 404);
    if (!canViewContactDetails(member, contact.data)) return fail("forbidden", "この名刺の画像を見る権限がありません。", 403);
    const fileId = card.data.image_google_file_id as string | null;
    if (!fileId) return fail("not_found", "画像は保存されていません。", 404);

    const connection = await supabase.from("organization_google_connections").select("encrypted_refresh_token,status,scopes").eq("club_id", member.club_id).maybeSingle();
    if (connection.error) throw connection.error;
    const connected = connection.data?.status === "active" && !isGoogleConnectionScopeMissing(connection.data.scopes, DRIVE_FILE_SCOPE);
    if (!connected && !isLegacyGoogleConfigured()) return fail("drive_not_connected", "部のGoogleドライブが接続されていません。", 503);
    const drive = connected ? organizationDrive(decryptGoogleToken(connection.data!.encrypted_refresh_token)) : googleDrive();

    let info;
    try { info = await drive.files.get({ fileId, fields: "mimeType,size,trashed", supportsAllDrives: true }); }
    catch { return fail("drive_unavailable", "ドライブから画像を取り出せませんでした。", 502); }
    const mimeType = info.data.mimeType ?? "";
    if (info.data.trashed) return fail("not_found", "画像はドライブのゴミ箱にあります。", 404);
    if (!allowed.has(mimeType)) return fail("unsupported_type", "表示できない形式の画像です。", 415);
    if (Number(info.data.size ?? 0) > MAX_BYTES) return fail("too_large", "画像が大きいため、ドライブで開いてください。", 413);
    const file = await drive.files.get({ fileId, alt: "media", supportsAllDrives: true }, { responseType: "arraybuffer" });
    return new Response(file.data as unknown as ArrayBuffer, { headers: { "Content-Type": mimeType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (error) { return apiError(error); }
}

function fail(error: string, message: string, status: number) {
  return Response.json({ error, message }, { status, headers: { "Cache-Control": "no-store" } });
}
