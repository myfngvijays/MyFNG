import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { uploadWhatsAppTemplateSample } from '@/lib/services/whatsappTemplateMetaCreate';

const ALLOWED_ADMIN_ROLES = ['SUPER_ADMIN', 'SUB_ADMIN'];

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  mp4: 'video/mp4',
  pdf: 'application/pdf',
};

async function assertAdmin(db: any) {
  const {
    data: { user },
    error: authError,
  } = await db.auth.getUser();
  if (authError || !user) return { ok: false, status: 401, error: 'Unauthorized' };

  const { data: userProfile } = await db
    .from('users_login')
    .select('id, roles!inner(role_code)')
    .eq('id', user.id)
    .maybeSingle();

  const roleCode = (userProfile as any)?.roles?.role_code;
  if (!userProfile || !ALLOWED_ADMIN_ROLES.includes(roleCode)) {
    return { ok: false, status: 403, error: 'Forbidden' };
  }
  return { ok: true };
}

function mimeForFile(file: File) {
  const fromType = String(file.type || '').trim().toLowerCase();
  if (fromType) return fromType;
  const ext = String(file.name || '').split('.').pop()?.toLowerCase() || '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const auth = await assertAdmin(supabase);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const form = await request.formData();
    const file = form.get('file');
    const headerFormat = String(form.get('header_format') || 'IMAGE').trim().toUpperCase();
    if (!(file instanceof File) || file.size <= 0) {
      return NextResponse.json({ error: 'Choose a file first' }, { status: 400 });
    }

    const mime = mimeForFile(file);
    const maxBytes = headerFormat === 'VIDEO' ? 16 * 1024 * 1024 : 5 * 1024 * 1024;
    if (file.size > maxBytes) {
      return NextResponse.json({ error: `File must be under ${Math.round(maxBytes / (1024 * 1024))} MB` }, { status: 400 });
    }

    if (headerFormat === 'IMAGE' && !/^image\/(jpeg|png|webp)/.test(mime)) {
      return NextResponse.json({ error: 'Image header needs JPG, PNG, or WEBP' }, { status: 400 });
    }
    if (headerFormat === 'VIDEO' && mime !== 'video/mp4') {
      return NextResponse.json({ error: 'Video header needs MP4' }, { status: 400 });
    }
    if (headerFormat === 'DOCUMENT' && mime !== 'application/pdf') {
      return NextResponse.json({ error: 'Document header needs PDF' }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const header_handle = await uploadWhatsAppTemplateSample(buffer, mime);

    let preview_url: string | null = null;
    if (headerFormat === 'IMAGE' && /^image\//.test(mime)) {
      const { supabaseAdmin } = getSupabaseAdmin();
      if (supabaseAdmin) {
        const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
        const filePath = `templates/create-sample-${Date.now()}.${ext}`;
        const uploaded = await supabaseAdmin.storage.from('whatsapp-media').upload(filePath, buffer, {
          contentType: mime,
          upsert: false,
        });
        if (!uploaded.error) {
          preview_url = supabaseAdmin.storage.from('whatsapp-media').getPublicUrl(filePath).data.publicUrl;
        }
      }
    }

    return NextResponse.json({ success: true, header_handle, preview_url, mime_type: mime });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Upload failed' }, { status: 500 });
  }
}