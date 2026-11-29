import { NextRequest, NextResponse } from 'next/server';
import { createClientFromRequest } from '@/lib/supabase/server';
import {
  DEFAULT_LEADSHARE_TEMPLATE,
  LEADSHARE_TEMPLATE_VARIABLES,
  normalizeLeadShareTemplate,
} from '@/shared/telecaller/leadShareText';
import { readLeadShareTemplateFromDb, writeLeadShareTemplateToDb } from '@/lib/telecaller/leadShareTemplateStore';

export const dynamic = 'force-dynamic';

async function requireCrmUser(request: NextRequest) {
  const supabase = await createClientFromRequest(request);
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) return { ok: false as const, status: 401, error: 'Unauthorized' };

  const { data: profile } = await supabase
    .from('users_login')
    .select('id, roles!role_id(role_code)')
    .eq('id', user.id)
    .maybeSingle();

  const roleCode = String((profile as { roles?: { role_code?: string } } | null)?.roles?.role_code || '')
    .trim()
    .toUpperCase();

  if (!['LEAD_MANAGER', 'SUPER_ADMIN', 'SUB_ADMIN', 'TELECALLER', 'APP_OPERATIONS'].includes(roleCode)) {
    return { ok: false as const, status: 403, error: 'Forbidden' };
  }

  const canManage = ['LEAD_MANAGER', 'SUPER_ADMIN', 'SUB_ADMIN'].includes(roleCode);
  return { ok: true as const, userId: String((profile as { id?: string } | null)?.id || user.id), canManage };
}

export async function GET(request: NextRequest) {
  const auth = await requireCrmUser(request);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  let template = DEFAULT_LEADSHARE_TEMPLATE;
  try {
    template = await readLeadShareTemplateFromDb();
  } catch {
    template = DEFAULT_LEADSHARE_TEMPLATE;
  }

  return NextResponse.json({
    template,
    default_template: DEFAULT_LEADSHARE_TEMPLATE,
    variables: LEADSHARE_TEMPLATE_VARIABLES,
    can_manage: auth.canManage,
  });
}

export async function PUT(request: NextRequest) {
  const auth = await requireCrmUser(request);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!auth.canManage) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  let body: { template?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const template = normalizeLeadShareTemplate(body?.template);
  const err = await writeLeadShareTemplateToDb(template, auth.userId);
  if (err) return NextResponse.json({ error: err }, { status: 500 });

  return NextResponse.json({ ok: true, template });
}