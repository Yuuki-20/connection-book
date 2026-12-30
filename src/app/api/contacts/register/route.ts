import { z } from "zod";
import { apiError } from "@/lib/api-error";
import { contactSchema, quickContactSchema } from "@/lib/domain";
import { createGoogleContact, DRIVE_FILE_SCOPE, findGoogleContactByEmail, isGoogleConnectionScopeMissing, isLegacyGoogleConfigured, uploadBusinessCard, uploadBusinessCardToOrganizationDrive } from "@/lib/google";
import { decryptGoogleToken } from "@/lib/google-token-crypto";
import { assertSameOrigin, requireMember } from "@/lib/server-auth";
import { canEditContact } from "@/lib/organization-mail";

// When the card belongs to someone already in the library, the user picks how to combine it (see DuplicateStep).
const mergeSchema = z.object({ targetContactId: z.string().uuid(), mode: z.enum(["overwrite", "append"]) }).nullable().optional();

const metadataSchema = z.object({
  contact: contactSchema,
  classification: z.enum(["important", "courtesy", "undecided", "no_contact"]),
  eventId: z.string().uuid().nullable(),
  rawText: z.string().max(50000),
  ocrCorrected: z.boolean(),
  imageSha256: z.string().regex(/^[a-f0-9]{64}$/),
  quickMode: z.literal(false).optional(),
  merge: mergeSchema,
});

const quickMetadataSchema = z.object({
  contact: quickContactSchema,
  classification: z.literal("undecided"),
  eventId: z.string().uuid().nullable(),
  rawText: z.string().max(50000),
  ocrCorrected: z.boolean(),
  imageSha256: z.string().regex(/^[a-f0-9]{64}$/),
  quickMode: z.literal(true),
  merge: mergeSchema,
});

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const { member, supabase } = await requireMember(request);
    const form = await request.formData();
    const image = form.get("image");
    const raw = JSON.parse(String(form.get("metadata") ?? "{}"));
    const parsed = raw.quickMode === true ? quickMetadataSchema.safeParse(raw) : metadataSchema.safeParse(raw);
    if (!(image instanceof File) || !image.type.startsWith("image/") || image.size > 10 * 1024 * 1024 || !parsed.success) {
      return Response.json({ error: "invalid_input", message: "名刺画像または入力内容を確認してください。" }, { status: 400 });
    }
    const input = parsed.data;
    const isQuick = "quickMode" in input && input.quickMode === true;
    if (input.eventId) {
      const event = await supabase.from("events").select("id").eq("club_id", member.club_id).eq("id", input.eventId).single();
      if (event.error) return Response.json({ error: "invalid_event", message: "選択中のイベントを確認してください。" }, { status: 409 });
    }
    if (input.merge?.mode === "overwrite") {
      const target = await supabase.from("contacts").select("created_by").eq("club_id", member.club_id).eq("id", input.merge.targetContactId).maybeSingle();
      if (target.error) throw target.error;
      if (!target.data) return Response.json({ error: "merge_target_missing", message: "統合先の名刺が見つかりません（削除された可能性があります）。重複確認からやり直してください。" }, { status: 409 });
      if (!canEditContact(member, target.data)) return Response.json({ error: "forbidden", message: "上書きできるのは、この名刺を登録した人と管理者だけです。「併記して保存」を選んでください。" }, { status: 403 });
    }
    const imageName = image.name || `business-card-${Date.now()}.jpg`;
    const registration = input.merge ? await supabase.rpc("merge_business_card_into_contact", {
      p_club_id: member.club_id,
      p_member_id: member.id,
      p_event_id: input.eventId,
      p_target_contact_id: input.merge.targetContactId,
      p_mode: input.merge.mode,
      // Quick mode is always "undecided"; merging must not downgrade an existing contact's classification.
      p_contact: { ...input.contact, classification: isQuick ? "" : input.classification },
      p_ocr_raw_text: input.rawText,
      p_ocr_corrected: input.ocrCorrected,
      p_image_sha256: input.imageSha256,
      p_image_name: imageName,
      p_image_mime_type: image.type,
    }) : await supabase.rpc("register_business_card_contact", {
      p_club_id: member.club_id,
      p_member_id: member.id,
      p_event_id: input.eventId,
      p_contact: { ...input.contact, classification: input.classification },
      p_ocr_raw_text: input.rawText,
      p_ocr_corrected: input.ocrCorrected,
      p_image_sha256: input.imageSha256,
      p_image_name: imageName,
      p_image_mime_type: image.type,
    });
    if (input.merge && registration.error?.code === "P0002") return Response.json({ error: "merge_target_missing", message: "統合先の名刺が見つかりません（削除された可能性があります）。重複確認からやり直してください。" }, { status: 409 });
    if (registration.error || !registration.data) throw registration.error ?? new Error("contact registration failed");
    const contactId = registration.data as string;
    // 既存の人物に「併記」したとき、その人が「登録のみ」のままだと礼儀・重要の処理（お礼メール・下書き）が通らない。登録のみからの格上げだけは行う。
    if (input.merge && !isQuick && (input.classification === "courtesy" || input.classification === "important")) {
      const promoted = await supabase.from("contacts").update({ classification: input.classification, updated_at: new Date().toISOString() }).eq("club_id", member.club_id).eq("id", contactId).eq("classification", "undecided");
      if (promoted.error) throw promoted.error;
    }
    const stored = await supabase.from("contacts").select("email,classification").eq("club_id", member.club_id).eq("id", contactId).maybeSingle();
    if (stored.error) throw stored.error;
    await supabase.from("audit_logs").insert([{club_id:member.club_id,actor_member_id:member.id,action:"classification_selected",entity_type:"contact",entity_id:contactId,metadata:{classification:input.classification}},{club_id:member.club_id,actor_member_id:member.id,action:input.ocrCorrected?"ocr_corrected":"ocr_confirmed",entity_type:"contact",entity_id:contactId,metadata:{}}]);
    const statuses = { drive: "pending", people: "pending" };

    // 同じ人の名刺が何枚もあるとき、前の名刺の画像の記録を書き換えないよう、今回足した1行だけを更新する。
    const card = await supabase.from("business_cards").select("id").eq("club_id", member.club_id).eq("contact_id", contactId).eq("captured_by", member.id).eq("image_sha256", input.imageSha256).order("captured_at", { ascending: false }).limit(1).maybeSingle();
    if (card.error) console.error("business card row lookup failed", card.error);
    const cardId = card.data?.id as string | undefined;
    const updateCard = async (values: Record<string, unknown>) => { if (cardId) await supabase.from("business_cards").update(values).eq("club_id", member.club_id).eq("id", cardId); };

    // 名刺画像の保存先：組織Googleアカウントのドライブ（ドライブ許可あり）→ 旧来の共用設定 → どちらも無ければ保存しない（skipped）。
    const orgConnection = await supabase.from("organization_google_connections").select("encrypted_refresh_token, status, scopes").eq("club_id", member.club_id).maybeSingle();
    const orgDrive = orgConnection.data?.status === "active" && !isGoogleConnectionScopeMissing(orgConnection.data.scopes, DRIVE_FILE_SCOPE) ? orgConnection.data : null;
    const fileName = `${input.contact.name}_${new Date().toISOString().slice(0, 10)}_${image.name}`;
    if (!orgDrive && !isLegacyGoogleConfigured()) {
      statuses.drive = "skipped";
      await updateCard({ drive_status: "skipped", drive_error: "画像の保存先（組織Googleアカウントのドライブ）が未接続です。" });
    } else if (!cardId) {
      statuses.drive = "failed";
    } else try {
      await updateCard({ drive_status: "processing", drive_error: null });
      const buffer = Buffer.from(await image.arrayBuffer());
      const uploaded = orgDrive
        ? await uploadBusinessCardToOrganizationDrive({ refreshToken: decryptGoogleToken(orgDrive.encrypted_refresh_token), clubId: member.club_id, file: buffer, name: fileName, mimeType: image.type })
        : await uploadBusinessCard(buffer, fileName, image.type);
      await Promise.all([
        updateCard({ image_google_file_id: uploaded.data.id, drive_status: "uploaded" }),
        supabase.from("google_files").insert({ club_id: member.club_id, contact_id: contactId, google_file_id: uploaded.data.id, kind: "business_card", name: uploaded.data.name ?? image.name, web_view_link: uploaded.data.webViewLink }),
      ]);
      statuses.drive = "uploaded";
    } catch (error) {
      const message = safeError(error); statuses.drive = "failed";
      await updateCard({ drive_status: "failed", drive_error: message });
    }

    // Google連絡先への登録は旧来の共用設定があるときだけ（組織接続には連絡先の権限を付けていない）。
    if (!isQuick && input.contact.email && input.merge?.mode !== "append" && isLegacyGoogleConfigured()) {
      try {
        await supabase.from("contacts").update({ people_sync_status: "processing", people_sync_error: null }).eq("club_id", member.club_id).eq("id", contactId);
        const person = await findGoogleContactByEmail(input.contact.email) ?? await createGoogleContact(input.contact);
        await supabase.from("contacts").update({ people_sync_status: "synced", google_person_resource_name: person.resourceName }).eq("club_id", member.club_id).eq("id", contactId);
        statuses.people = "synced";
      } catch (error) {
        const message = safeError(error); statuses.people = "failed";
        await supabase.from("contacts").update({ people_sync_status: "failed", people_sync_error: message }).eq("club_id", member.club_id).eq("id", contactId);
      }
    } else { statuses.people = "skipped"; }
    return Response.json({ ok: true, contactId, contact: stored.data ?? null, merged: input.merge?.mode ?? null, statuses }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}

function safeError(error: unknown) {
  return (error instanceof Error ? error.message : "external service failed").slice(0, 1000);
}
