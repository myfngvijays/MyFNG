import { NextRequest, NextResponse } from 'next/server';
import { createClientFromRequest } from '@/lib/supabase/server';
import { resolveUserProfile } from '@/lib/telecaller/resolveUserProfile';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { loadWaAccountScope, messageInWaScope } from '@/lib/whatsapp/accountScope';
import { loadOtpOutbounds, mergeOtpChats } from '@/lib/whatsapp/otpInbox';
import { visibleWhatsAppText } from '@/lib/whatsapp/visibleMessageText';
import { toWhatsAppPhone } from '@/lib/phoneIntl';
import {
  isWhatsAppInboxAutoReplyRow,
  resolveWhatsAppInboxPending,
  type WaInboxLeadTouchFields,
} from '@/lib/whatsapp/inboxPending';
import { attachMembershipFlags } from '@/lib/crm/membershipCustomer';

const ALLOWED_ROLE_CODES = [
  'SUPER_ADMIN',
  'SUB_ADMIN',
  'RSA_MANAGER',
  'TELECALLER',
  'LEAD_MANAGER',
];

function waLineFromLead(row: any): '9696' | '6161' {
  const meta = row?.coupon_meta && typeof row.coupon_meta === 'object' ? row.coupon_meta : {};
  const biz = String(meta.wa_business_phone || meta.wa_inbox || '').replace(/\D/g, '');
  const source = String(row?.lead_source || '');
  if (biz.endsWith('9167779696') || source.includes('9167779696') || meta.telecrm_whatsapp) return '9696';
  return '6161';
}

function normalizePhone(phone: string): string {
  // Keeps a foreign country code (e.g. +966); Indian numbers become 91XXXXXXXXXX.
  return toWhatsAppPhone(phone);
}

function messagePreviewFromRow(row: any): string {
  const visible = visibleWhatsAppText(row);
  if (visible) return visible;
  const text = String(row?.text_body || '').trim();
  if (text && !/^template:\s*/i.test(text)) return text;

  const caption = String(row?.media_caption || '').trim();
  if (caption) return caption;

  const template = String(row?.template_name || '').trim();
  if (template) return `Template: ${template}`;

  const type = String(row?.message_type || '').trim().toUpperCase();
  if (type === 'IMAGE') return 'Image';
  if (type === 'VIDEO') return 'Video';
  if (type === 'AUDIO') return 'Audio';
  if (type === 'DOCUMENT') return 'Document';
  if (type === 'TEMPLATE') return 'Template message';
  return 'Message';
}

function ts(value?: string | null): number {
  if (!value) return 0;
  const n = new Date(value).getTime();
  return Number.isNaN(n) ? 0 : n;
}

function getChatPhone(row: any): string {
  const direction = String(row?.direction || '').toUpperCase();
  const sender = normalizePhone(String(row?.sender_phone || ''));
  const recipient = normalizePhone(String(row?.recipient_phone || ''));

  if (direction === 'INBOUND') return sender;
  if (direction === 'OUTBOUND') return recipient;
  return recipient || sender;
}

type UnreadStreakEntry = {
  count: number;
  sealed: boolean;
  /** Newest message in thread (incl. MISA / bots) — drives Pending tab. */
  latestDir?: 'INBOUND' | 'OUTBOUND';
  /** Newest non-bot message — unread / “needs human” streak. */
  humanDir?: 'INBOUND' | 'OUTBOUND';
};

/** Trailing inbound streak (newest→oldest). Stops at first human outbound or last_read_at. */
function bumpUnreadStreak(
  state: Map<string, UnreadStreakEntry>,
  phone: string,
  direction: string,
  createdAt?: string | null,
  lastReadAt?: string | null,
  autoReply = false,
) {
  let entry = state.get(phone);
  if (!entry) {
    entry = { count: 0, sealed: false };
    state.set(phone, entry);
  }
  const dirUp = String(direction || '').toUpperCase();
  if (!entry.latestDir && (dirUp === 'INBOUND' || dirUp === 'OUTBOUND')) {
    entry.latestDir = dirUp === 'INBOUND' ? 'INBOUND' : 'OUTBOUND';
  }
  // Unread streak ignores bot rows; Pending tab uses latestDir above.
  if (autoReply) return;
  if (!entry.humanDir) {
    entry.humanDir = String(direction || '').toUpperCase() === 'INBOUND' ? 'INBOUND' : 'OUTBOUND';
  }
  if (entry.sealed) return;
  if (lastReadAt && createdAt) {
    const msgTs = new Date(createdAt).getTime();
    const readTs = new Date(lastReadAt).getTime();
    if (Number.isFinite(msgTs) && Number.isFinite(readTs) && msgTs <= readTs) {
      entry.sealed = true;
      return;
    }
  }
  if (String(direction || '').toUpperCase() === 'INBOUND') {
    entry.count += 1;
  } else {
    entry.sealed = true;
  }
}

/** Pending tab: customer sent the last message in the thread (any reply — MISA or human — clears this). */
function awaitingReplyForChat(
  streak: Map<string, UnreadStreakEntry>,
  phone?: string,
  lastDirection?: string | null,
): boolean | undefined {
  const latest = phone ? streak.get(phone)?.latestDir : undefined;
  if (latest) return latest === 'INBOUND';
  const human = phone ? streak.get(phone)?.humanDir : undefined;
  if (human) return human === 'INBOUND';
  const d = String(lastDirection || '').toUpperCase();
  if (d === 'INBOUND' || d === 'OUTBOUND') return d === 'INBOUND';
  return undefined;
}

function finalizeAwaitingReply(
  unreadStreak: Map<string, UnreadStreakEntry>,
  chat: {
    phone?: string;
    last_direction?: string | null;
    last_inbound_at?: string | null;
    _lead_touch?: WaInboxLeadTouchFields;
  },
): boolean {
  let fromThread = awaitingReplyForChat(unreadStreak, chat.phone, chat.last_direction);
  if (fromThread === undefined) {
    fromThread = String(chat.last_direction || '').toUpperCase() === 'INBOUND';
  }
  return resolveWhatsAppInboxPending({
    awaitingFromThread: Boolean(fromThread),
    lead: chat._lead_touch,
    waLastInboundAt: chat.last_inbound_at,
  });
}

function unreadCountForChat(
  chat: { last_direction?: string | null; unread_count?: number | null; last_message_at?: string | null },
  streak?: Map<string, UnreadStreakEntry>,
  phone?: string,
  readMap?: Map<string, string>,
): number {
  if (phone && streak?.has(phone)) return streak.get(phone)!.count;
  const lastRead = phone && readMap?.get(phone);
  if (lastRead && chat.last_message_at) {
    const msgTs = new Date(chat.last_message_at).getTime();
    const readTs = new Date(lastRead).getTime();
    if (Number.isFinite(msgTs) && Number.isFinite(readTs) && msgTs <= readTs) return 0;
  }
  if (typeof chat.unread_count === 'number' && chat.unread_count >= 0) return chat.unread_count;
  return String(chat.last_direction || '').toUpperCase() === 'INBOUND' ? 1 : 0;
}

const INBOX_COLUMNS =
  'direction, sender_phone, recipient_phone, message_type, text_body, media_caption, template_name, status, created_at, meta';

/** Newest messages first. Campaign sends are read separately so a big one cannot push replies out of the inbox. */
async function loadRecentInboxRows(db: any, chatLimit: number, campaignLimit: number, searchDigits: string): Promise<any[]> {
  const base = () => {
    let query = db.from('whatsapp_messages').select(INBOX_COLUMNS).order('created_at', { ascending: false });
    if (searchDigits.length >= 4) {
      query = query.or(`sender_phone.ilike.%${searchDigits}%,recipient_phone.ilike.%${searchDigits}%`);
    }
    return query;
  };
  const [chats, campaigns] = await Promise.all([
    base().or('meta->>source.is.null,meta->>source.neq.bulk').limit(chatLimit),
    base().eq('meta->>source', 'bulk').limit(campaignLimit),
  ]);
  if (chats.error) console.warn('[whatsapp/chats] recent messages skipped:', chats.error.message);
  return [...(chats.data || []), ...(campaigns.data || [])].sort((a, b) => ts(b.created_at) - ts(a.created_at));
}

/** Everyone a bulk campaign went to from this number, newest first, one page at a time. */
async function loadCampaignChats(db: any, accountId: string, before: string, searchDigits: string) {
  const PAGE = 100;
  const scope = await loadWaAccountScope(accountId || 'settings');
  const chats = new Map<string, any>();
  let cursor = before;
  let more = true;
  for (let round = 0; round < 5 && more && chats.size < PAGE; round += 1) {
    let query = db
      .from('whatsapp_messages')
      .select(INBOX_COLUMNS)
      .eq('meta->>source', 'bulk')
      .eq('direction', 'OUTBOUND')
      .order('created_at', { ascending: false })
      .limit(PAGE);
    if (scope.source === 'connected' && scope.phoneNumberId) query = query.eq('meta->>phone_number_id', scope.phoneNumberId);
    if (searchDigits.length >= 4) query = query.ilike('recipient_phone', `%${searchDigits}%`);
    if (cursor) query = query.lt('created_at', cursor);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    const rows = data || [];
    more = rows.length === PAGE;
    if (rows.length) cursor = rows[rows.length - 1].created_at;
    for (const row of rows) {
      const phone = getChatPhone(row);
      if (!phone || chats.has(phone) || !messageInWaScope(row, scope)) continue;
      chats.set(phone, {
        phone,
        customer_name: null,
        last_message_preview: messagePreviewFromRow(row),
        last_message_type: row.message_type || null,
        last_direction: row.direction || null,
        last_status: row.status || null,
        last_message_at: row.created_at || null,
        campaign_name: row.meta?.campaign_name || null,
      });
    }
  }
  return { chats: Array.from(chats.values()), next_before: more ? cursor : null };
}

async function loadReadMapForUser(db: any, userId: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!userId) return map;
  try {
    const { data, error } = await db
      .from('whatsapp_chat_reads')
      .select('phone, last_read_at')
      .eq('user_id', userId)
      .limit(2000);
    if (error) {
      console.warn('[whatsapp/chats] read map skipped:', error.message);
      return map;
    }
    for (const row of data || []) {
      const phone = normalizePhone(String(row?.phone || ''));
      const at = String(row?.last_read_at || '').trim();
      if (phone && at) map.set(phone, at);
    }
  } catch (err) {
    console.warn('[whatsapp/chats] read map failed', err);
  }
  return map;
}

function leadMessagePreview(lead: any): string {
  const meta = lead?.coupon_meta && typeof lead.coupon_meta === 'object' ? lead.coupon_meta : {};
  const fromMeta =
    String(meta.last_inbound_message || meta.first_message || '').trim() ||
    String(meta.meta_referral?.headline || '').trim();
  if (fromMeta) return fromMeta.slice(0, 180);
  const fromProblem = String(lead?.problem_description || lead?.description || '').trim();
  if (fromProblem) return fromProblem.slice(0, 180);
  const label = String(meta.last_call_label || '').trim();
  if (label) return label.slice(0, 180);
  const name = String(lead?.customer_name || '').trim();
  if (name) return `Lead: ${name}`;
  return 'No WhatsApp messages yet';
}

async function loadTelecallerLeadPhones(
  db: any,
  telecallerId: string,
  unassigned: boolean,
): Promise<Map<string, any>> {
  const byPhone = new Map<string, any>();
  // Hard cap — inbox must stay fast (no multi-page scan + N+1 WA lookups).
  const LIMIT = 120;

  let query = db
    .from('service_leads')
    .select(
      'customer_phone, customer_name, problem_description, description, coupon_meta, lead_source, updated_at, created_at, last_call_at, total_calls',
    )
    .is('deleted_at', null)
    .not('customer_phone', 'is', null)
    .order('updated_at', { ascending: false })
    .limit(LIMIT);

  query = unassigned
    ? query.is('assigned_telecaller_id', null)
    : query.or(
        `assigned_telecaller_id.eq.${telecallerId},and(created_by_id.eq.${telecallerId},assigned_telecaller_id.is.null)`,
      );

  let { data, error } = await query;

  // Fallback if created_by_id missing / filter rejected
  if (error && !unassigned) {
    console.warn('[whatsapp/chats] assignee or-filter failed, assigned-only', error.message);
    const retry = await db
      .from('service_leads')
      .select(
        'customer_phone, customer_name, problem_description, description, coupon_meta, lead_source, updated_at, created_at, last_call_at, total_calls',
      )
      .is('deleted_at', null)
      .not('customer_phone', 'is', null)
      .eq('assigned_telecaller_id', telecallerId)
      .order('updated_at', { ascending: false })
      .limit(LIMIT);
    data = retry.data;
    error = retry.error;
  }

  if (error) throw error;

  for (const row of data || []) {
    const phone = normalizePhone(String(row.customer_phone || ''));
    if (!phone || byPhone.has(phone)) continue;
    const meta = row?.coupon_meta && typeof row.coupon_meta === 'object' ? row.coupon_meta : {};
    // Real inbound only — do not fall back to updated_at (breaks 24h window Closed tab).
    const metaInboundAt = String(meta.last_inbound_at || meta.inbound_at || '').trim() || null;
    const preview = leadMessagePreview(row);
    const waInbound = Boolean(meta.whatsapp_inbound || meta.whatsapp_enquiry);
    byPhone.set(phone, {
      phone,
      customer_name: String(row.customer_name || '').trim() || null,
      lead_message_preview: preview,
      lead_inbound_at: metaInboundAt,
      whatsapp_inbound: waInbound,
      last_message_preview: preview,
      last_message_type: null,
      last_direction: waInbound ? 'INBOUND' : null,
      last_status: null,
      last_message_at: metaInboundAt || row.updated_at || row.created_at || null,
      last_inbound_at: metaInboundAt,
      wa_line: waLineFromLead(row),
      _lead_touch: {
        last_call_at: row.last_call_at,
        updated_at: row.updated_at,
        total_calls: row.total_calls,
        coupon_meta: meta,
      } satisfies WaInboxLeadTouchFields,
    });
  }

  return byPhone;
}

/** Lead Manager / admins: CRM leads with phones; optional assignee filter. */
async function loadAllCrmLeadPhones(
  db: any,
  searchDigits: string,
  opts?: { telecallerId?: string; unassignedOnly?: boolean; searchName?: string },
): Promise<Map<string, any>> {
  const byPhone = new Map<string, any>();
  const LIMIT = 200;
  const telecallerId = String(opts?.telecallerId || '').trim();
  const unassignedOnly = Boolean(opts?.unassignedOnly);
  const searchName = String(opts?.searchName || '').trim();

  const selectCols =
    'customer_phone, customer_name, problem_description, description, coupon_meta, lead_source, updated_at, created_at, last_call_at, total_calls, assigned_telecaller_id, assigned_telecaller:users_login!assigned_telecaller_id(id, full_name)';

  let query = db
    .from('service_leads')
    .select(selectCols)
    .is('deleted_at', null)
    .not('customer_phone', 'is', null)
    .order('updated_at', { ascending: false })
    .limit(LIMIT);

  if (unassignedOnly) query = query.is('assigned_telecaller_id', null);
  else if (telecallerId) query = query.eq('assigned_telecaller_id', telecallerId);

  if (searchDigits) {
    query = query.ilike('customer_phone', `%${searchDigits}%`);
  } else if (searchName) {
    query = query.ilike('customer_name', `%${searchName}%`);
  }

  let { data, error } = await query;
  if (error) {
    // Fallback without join / soft-delete for older schemas
    let retry = db
      .from('service_leads')
      .select(
        'customer_phone, customer_name, problem_description, description, coupon_meta, lead_source, updated_at, created_at, last_call_at, total_calls, assigned_telecaller_id',
      )
      .not('customer_phone', 'is', null)
      .order('updated_at', { ascending: false })
      .limit(LIMIT);
    if (!/deleted_at/i.test(String(error.message || ''))) {
      retry = retry.is('deleted_at', null);
    }
    if (unassignedOnly) retry = retry.is('assigned_telecaller_id', null);
    else if (telecallerId) retry = retry.eq('assigned_telecaller_id', telecallerId);
    if (searchDigits) retry = retry.ilike('customer_phone', `%${searchDigits}%`);
    else if (searchName) retry = retry.ilike('customer_name', `%${searchName}%`);
    const second = await retry;
    data = second.data;
    error = second.error;
  }
  if (error) throw error;

  const nameQ = searchName.toLowerCase();
  for (const row of data || []) {
    const phone = normalizePhone(String(row.customer_phone || ''));
    if (!phone || byPhone.has(phone)) continue;
    if (searchDigits && !phone.includes(searchDigits)) continue;
    const customerName = String(row.customer_name || '').trim() || null;
    if (nameQ && !String(customerName || '').toLowerCase().includes(nameQ)) continue;
    const meta = row?.coupon_meta && typeof row.coupon_meta === 'object' ? row.coupon_meta : {};
    const metaInboundAt = String(meta.last_inbound_at || meta.inbound_at || '').trim() || null;
    const preview = leadMessagePreview(row);
    const waInbound = Boolean(meta.whatsapp_inbound || meta.whatsapp_enquiry);
    const assignee = row?.assigned_telecaller;
    byPhone.set(phone, {
      phone,
      customer_name: customerName,
      assigned_telecaller_id: row.assigned_telecaller_id || null,
      assigned_telecaller_name: String(assignee?.full_name || '').trim() || null,
      last_message_preview: preview,
      last_message_type: null,
      last_direction: waInbound ? 'INBOUND' : null,
      last_status: null,
      last_message_at: metaInboundAt || row.updated_at || row.created_at || null,
      last_inbound_at: metaInboundAt,
      wa_line: waLineFromLead(row),
      _lead_touch: {
        last_call_at: row.last_call_at,
        updated_at: row.updated_at,
        total_calls: row.total_calls,
        coupon_meta: meta,
      } satisfies WaInboxLeadTouchFields,
    });
  }

  return byPhone;
}

async function enrichChatsWithMembership(db: any, chats: any[]) {
  if (!chats?.length) return chats;
  try {
    const flagged = await attachMembershipFlags(
      db,
      chats.map((c) => ({ ...c, customer_phone: c.phone })),
    );
    return chats.map((c, i) => ({ ...c, has_membership: Boolean(flagged[i]?.has_membership) }));
  } catch {
    return chats.map((c) => ({ ...c, has_membership: false }));
  }
}

function touchLastInbound(chat: any, direction: string, createdAt: unknown) {
  if (String(direction || '').trim().toUpperCase() !== 'INBOUND') return;
  const rowTs = ts(createdAt);
  if (!Number.isFinite(rowTs) || rowTs <= 0) return;
  const prevTs = ts(chat?.last_inbound_at);
  if (!chat.last_inbound_at || rowTs >= prevTs) {
    chat.last_inbound_at = createdAt;
  }
}

async function getTelecallerWhatsappChats(
  db: any,
  telecallerId: string,
  mode: string,
  searchDigits: string,
  searchName = '',
  readMap?: Map<string, string>,
) {
  const unassigned = mode === 'unassigned';
  const byPhone = await loadTelecallerLeadPhones(db, telecallerId, unassigned);

  // Also include explicit WhatsApp chat assignments for this telecaller.
  if (!unassigned) {
    try {
      const { data: assignedRows, error: assignedError } = await db
        .from('whatsapp_chat_assignments')
        .select('phone')
        .contains('assigned_to_ids', [telecallerId])
        .limit(80);
      if (!assignedError) {
        for (const row of assignedRows || []) {
          const phone = normalizePhone(String(row?.phone || ''));
          if (!phone || byPhone.has(phone)) continue;
          byPhone.set(phone, {
            phone,
            customer_name: null,
            last_message_preview: 'Assigned WhatsApp chat',
            last_message_type: null,
            last_direction: null,
            last_status: null,
            last_message_at: null,
          });
        }
      }
    } catch {
      /* assignments table optional */
    }
  }

  if (searchDigits) {
    for (const phone of [...byPhone.keys()]) {
      if (!phone.includes(searchDigits)) byPhone.delete(phone);
    }
  } else if (searchName) {
    const q = searchName.toLowerCase();
    for (const [phone, row] of [...byPhone.entries()]) {
      const name = String(row?.customer_name || '').toLowerCase();
      if (!name.includes(q)) byPhone.delete(phone);
    }
  }

  // Light unread enrich from recent WA messages (trailing inbound streak).
  const unreadStreak = new Map<string, UnreadStreakEntry>();
  try {
    const phones = [...byPhone.keys()].slice(0, 120);
    if (phones.length > 0) {
      const { data: recentMsgs } = await db
        .from('whatsapp_messages')
        .select('direction, sender_phone, recipient_phone, created_at, meta')
        .order('created_at', { ascending: false })
        .limit(1200);
      for (const row of recentMsgs || []) {
        const phone = getChatPhone(row);
        if (!phone || !byPhone.has(phone)) continue;
        bumpUnreadStreak(
          unreadStreak,
          phone,
          String(row?.direction || ''),
          row?.created_at,
          readMap?.get(phone),
          isWhatsAppInboxAutoReplyRow(row),
        );
        const existing = byPhone.get(phone);
        const rowTs = ts(row?.created_at);
        if (existing && rowTs >= ts(existing.last_message_at)) {
          existing.last_direction = row?.direction || existing.last_direction;
          existing.last_message_at = row?.created_at || existing.last_message_at;
        }
        if (existing) touchLastInbound(existing, String(row?.direction || ''), row?.created_at);
      }
    }
  } catch {
    /* optional */
  }

  // Skip N+1 whatsapp_messages enrich — lead preview is enough for inbox list.
  // Opening a chat loads full history separately.
  const chats = Array.from(byPhone.values())
    .map(({ lead_message_preview: _lp, lead_inbound_at, whatsapp_inbound: _wi, _lead_touch, ...rest }) => {
      const last_inbound_at = rest.last_inbound_at || lead_inbound_at || null;
      return {
        ...rest,
        last_inbound_at,
        unread_count: unreadCountForChat(rest, unreadStreak, rest.phone, readMap),
        awaiting_reply: finalizeAwaitingReply(unreadStreak, {
          phone: rest.phone,
          last_direction: rest.last_direction,
          last_inbound_at,
          _lead_touch,
        }),
      };
    })
    .sort((a, b) => ts(b.last_message_at) - ts(a.last_message_at));

  const enriched = await enrichChatsWithMembership(db, chats);

  return {
    chats: enriched,
    count: enriched.length,
    lead_count: enriched.length,
    scanned_messages: 0,
  };
}

export async function GET(request: NextRequest) {
  try {
    const supabase = await createClientFromRequest(request);
    const db: any = supabase;

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const userProfile = await resolveUserProfile(db, user);
    if (!userProfile) return NextResponse.json({ error: 'User profile not found' }, { status: 404 });
    const roleCode = String((userProfile as any)?.roles?.role_code || '').toUpperCase();
    if (!ALLOWED_ROLE_CODES.includes(roleCode)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const mode = String(request.nextUrl.searchParams.get('mode') || 'assigned').toLowerCase();
    const scanRaw = Number(request.nextUrl.searchParams.get('scan') || 50000);
    const scanLimit = Number.isFinite(scanRaw) ? Math.max(200, Math.min(200000, Math.floor(scanRaw))) : 50000;
    const searchRaw = String(request.nextUrl.searchParams.get('search') || '').trim();
    const searchDigits = searchRaw.replace(/\D/g, '');
    const searchName = searchRaw.replace(/[0-9+\s().\-]/g, '').trim();

    if (roleCode === 'TELECALLER') {
      const { supabaseAdmin, error: adminError } = getSupabaseAdmin();
      if (!supabaseAdmin) {
        return NextResponse.json(
          { error: adminError || 'Server configuration error' },
          { status: 503 },
        );
      }
      // Telecallers only work assigned leads; unassigned pool is distributed by admin.
      if (mode === 'unassigned') {
        return NextResponse.json({
          success: true,
          chats: [],
          count: 0,
          lead_count: 0,
          scanned_messages: 0,
          mode,
          scope: 'unassigned_leads_disabled',
        });
      }
      const result = await getTelecallerWhatsappChats(
        supabaseAdmin,
        String(userProfile.id),
        mode,
        searchDigits,
        searchName,
        await loadReadMapForUser(supabaseAdmin, String(userProfile.id)),
      );
      return NextResponse.json({
        success: true,
        ...result,
        mode,
        scope: mode === 'unassigned' ? 'unassigned_leads' : 'my_assigned_leads',
      });
    }

    // Lead Manager / admins: full CRM lead inbox (not assignee-scoped).
    // Use service role — user RLS often hides service_leads / whatsapp_messages.
    if (roleCode === 'LEAD_MANAGER' || roleCode === 'SUPER_ADMIN' || roleCode === 'SUB_ADMIN') {
      const { supabaseAdmin, error: adminError } = getSupabaseAdmin();
      if (!supabaseAdmin) {
        return NextResponse.json(
          { error: adminError || 'Server configuration error' },
          { status: 503 },
        );
      }

      if (request.nextUrl.searchParams.get('view') === 'campaign') {
        const before = String(request.nextUrl.searchParams.get('before') || '').trim();
        const result = await loadCampaignChats(
          supabaseAdmin,
          String(request.nextUrl.searchParams.get('account') || '').trim(),
          before && !Number.isNaN(Date.parse(before)) ? before : '',
          searchDigits,
        );
        return NextResponse.json({ success: true, ...result });
      }

      const telecallerFilter = String(request.nextUrl.searchParams.get('telecaller_id') || '').trim();
      const unassignedOnly = request.nextUrl.searchParams.get('unassigned') === '1';
      const assigneeScoped = Boolean(telecallerFilter || unassignedOnly);

      const byPhone = await loadAllCrmLeadPhones(supabaseAdmin, searchDigits, {
        telecallerId: telecallerFilter || undefined,
        unassignedOnly,
        searchName: searchDigits ? undefined : searchName || undefined,
      });

      // Also include explicit WhatsApp chat assignments for a selected telecaller.
      if (telecallerFilter) {
        try {
          const { data: assignedRows } = await supabaseAdmin
            .from('whatsapp_chat_assignments')
            .select('phone')
            .contains('assigned_to_ids', [telecallerFilter])
            .limit(120);
          for (const row of assignedRows || []) {
            const phone = normalizePhone(String(row?.phone || ''));
            if (!phone || byPhone.has(phone)) continue;
            if (searchDigits && !phone.includes(searchDigits)) continue;
            // Name-only search: skip nameless assignment rows.
            if (!searchDigits && searchName) continue;
            byPhone.set(phone, {
              phone,
              customer_name: null,
              assigned_telecaller_id: telecallerFilter,
              assigned_telecaller_name: null,
              last_message_preview: 'Assigned WhatsApp chat',
              last_message_type: null,
              last_direction: null,
              last_status: null,
              last_message_at: null,
            });
          }
        } catch {
          /* optional */
        }
      }

      // Merge recent WhatsApp threads only when viewing full inbox (not assignee-filtered),
      // otherwise filter would be polluted with unrelated chats.
      // Skip message-merge when searching by name — keep name-matched leads only.
      const readMap = await loadReadMapForUser(supabaseAdmin, String(userProfile.id));
      const unreadStreak = new Map<string, UnreadStreakEntry>();
      if (!assigneeScoped && !searchName) {
        try {
          const recentMsgs = await loadRecentInboxRows(supabaseAdmin, 800, 200, searchDigits);

          for (const row of recentMsgs) {
            const phone = getChatPhone(row);
            if (!phone) continue;
            if (searchDigits && !phone.includes(searchDigits)) continue;
            bumpUnreadStreak(
              unreadStreak,
              phone,
              String(row?.direction || ''),
              row?.created_at,
              readMap.get(phone),
              isWhatsAppInboxAutoReplyRow(row),
            );
            const preview = messagePreviewFromRow(row);
            const existing = byPhone.get(phone);
            const rowTs = ts(row?.created_at);
            const existingTs = ts(existing?.last_message_at);
            if (!existing || rowTs >= existingTs) {
              byPhone.set(phone, {
                phone,
                customer_name: existing?.customer_name || null,
                assigned_telecaller_id: existing?.assigned_telecaller_id || null,
                assigned_telecaller_name: existing?.assigned_telecaller_name || null,
                last_message_preview: preview,
                last_message_type: row?.message_type || null,
                last_direction: row?.direction || null,
                last_status: row?.status || null,
                last_message_at: row?.created_at || existing?.last_message_at || null,
                last_inbound_at: existing?.last_inbound_at || null,
                wa_line: existing?.wa_line || '6161',
              });
            }
            const merged = byPhone.get(phone);
            if (merged) touchLastInbound(merged, String(row?.direction || ''), row?.created_at);
          }
        } catch (mergeErr) {
          console.warn('[whatsapp/chats] message merge skipped', mergeErr);
        }
      } else if (byPhone.size > 0) {
        // Assignee-filtered inbox: still compute unread for listed phones.
        try {
          const { data: recentMsgs } = await supabaseAdmin
            .from('whatsapp_messages')
            .select(
              'direction, sender_phone, recipient_phone, created_at, message_type, text_body, media_caption, template_name, status, meta',
            )
            .order('created_at', { ascending: false })
            .limit(1200);
          for (const row of recentMsgs || []) {
            const phone = getChatPhone(row);
            if (!phone || !byPhone.has(phone)) continue;
            bumpUnreadStreak(
              unreadStreak,
              phone,
              String(row?.direction || ''),
              row?.created_at,
              readMap.get(phone),
              isWhatsAppInboxAutoReplyRow(row),
            );
            const existing = byPhone.get(phone);
            const rowTs = ts(row?.created_at);
            if (existing && rowTs >= ts(existing.last_message_at)) {
              existing.last_message_preview = messagePreviewFromRow(row);
              existing.last_message_type = row?.message_type || existing.last_message_type;
              existing.last_direction = row?.direction || existing.last_direction;
              existing.last_status = row?.status || existing.last_status;
              existing.last_message_at = row?.created_at || existing.last_message_at;
            }
            if (existing) touchLastInbound(existing, String(row?.direction || ''), row?.created_at);
          }
        } catch {
          /* optional */
        }
      }

      let chats = Array.from(byPhone.values())
        .map(({ _lead_touch, ...chat }) => ({
          ...chat,
          unread_count: unreadCountForChat(chat, unreadStreak, chat.phone, readMap),
          awaiting_reply: finalizeAwaitingReply(unreadStreak, { ...chat, _lead_touch }),
        }))
        .sort((a, b) => ts(b.last_message_at) - ts(a.last_message_at));

      const accountParam = String(request.nextUrl.searchParams.get('account') || '').trim();
      const accountScope = await loadWaAccountScope(accountParam || 'settings');
      if (accountParam && accountParam !== 'settings' && accountScope.source === 'connected') {
          const matched = new Map<string, any>();
          const scopedMsgs = await loadRecentInboxRows(supabaseAdmin, 2000, 500, searchDigits);
          for (const row of scopedMsgs) {
            if (!messageInWaScope(row, accountScope)) continue;
            const phone = getChatPhone(row);
            if (!phone) continue;
            if (searchDigits && !phone.includes(searchDigits)) continue;
            const previous = matched.get(phone);
            const rowTs = ts(row?.created_at);
            if (previous && ts(previous.last_message_at) > rowTs) continue;
            const lead = byPhone.get(phone);
            matched.set(phone, {
              phone,
              customer_name: lead?.customer_name || null,
              last_message_preview: messagePreviewFromRow(row),
              last_message_type: row?.message_type || null,
              last_direction: row?.direction || null,
              last_status: row?.status || null,
              last_message_at: row?.created_at || null,
              unread_count: unreadCountForChat(lead || { phone, last_message_at: row?.created_at }, unreadStreak, phone, readMap),
              awaiting_reply: finalizeAwaitingReply(unreadStreak, {
                phone,
                last_direction: row?.direction,
                last_inbound_at: lead?.last_inbound_at,
                _lead_touch: lead?._lead_touch,
              }),
              wa_line: lead?.wa_line || '6161',
            });
          }
          chats = Array.from(matched.values()).sort((a, b) => ts(b.last_message_at) - ts(a.last_message_at));
      }

      try {
        const otpRows = await loadOtpOutbounds(supabaseAdmin, accountScope);
        chats = mergeOtpChats(chats, otpRows, { searchDigits, searchName });
      } catch (otpErr) {
        console.warn('[whatsapp/chats] otp inbox merge skipped', otpErr);
      }

      chats = await enrichChatsWithMembership(supabaseAdmin ?? db, chats);

      return NextResponse.json({
        success: true,
        chats,
        count: chats.length,
        lead_count: chats.length,
        scanned_messages: 0,
        mode,
        scope: unassignedOnly
          ? 'unassigned_leads'
          : telecallerFilter
            ? 'assignee_leads'
            : 'all_crm_leads',
        telecaller_id: telecallerFilter || null,
        unassigned: unassignedOnly,
      });
    }

    let assignedPhoneSet: Set<string> | null = null;
    let excludePhoneSet: Set<string> | null = null;

    if (roleCode === 'RSA_MANAGER') {
      if (mode === 'unassigned') {
        const allAssignedPhones: string[] = [];
        let assignOffset = 0;
        const assignBatch = 1000;
        while (true) {
          const { data: batch, error: batchError } = await db
            .from('whatsapp_chat_assignments')
            .select('phone')
            .range(assignOffset, assignOffset + assignBatch - 1);
          if (batchError) {
            return NextResponse.json({ error: batchError.message || 'Failed to load assignments' }, { status: 500 });
          }
          const rows = batch || [];
          for (const row of rows) {
            const p = normalizePhone(String(row?.phone || ''));
            if (p) allAssignedPhones.push(p);
          }
          if (rows.length < assignBatch) break;
          assignOffset += assignBatch;
        }
        excludePhoneSet = new Set(allAssignedPhones);
      } else {
        const { data: assignedRows, error: assignedError } = await db
          .from('whatsapp_chat_assignments')
          .select('phone')
          .contains('assigned_to_ids', [userProfile.id]);
        if (assignedError) {
          return NextResponse.json({ error: assignedError.message || 'Failed to load assigned chats' }, { status: 500 });
        }
        assignedPhoneSet = new Set(
          (assignedRows || [])
            .map((row: any) => normalizePhone(String(row?.phone || '')))
            .filter(Boolean)
        );
        if (assignedPhoneSet.size === 0) {
          return NextResponse.json({
            success: true,
            chats: [],
            count: 0,
            scanned_messages: 0,
          });
        }
      }
    }

    const limitRaw = Number(request.nextUrl.searchParams.get('limit') || 2000);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(5000, Math.floor(limitRaw))) : 2000;

    const batchSize = 1000;
    const byPhone = new Map<string, any>();
    const readMap = await loadReadMapForUser(db, String(userProfile.id));
    const unreadStreak = new Map<string, UnreadStreakEntry>();
    let scanned = 0;
    let cursorCreatedAt: string | null = null;
    let page = 0;

    while (scanned < scanLimit && byPhone.size < limit && page < 200) {
      page += 1;
      let query = db
        .from('whatsapp_messages')
        .select(
          'id, direction, sender_phone, recipient_phone, message_type, text_body, media_caption, template_name, status, created_at, meta'
        )
        .order('created_at', { ascending: false })
        .limit(batchSize);

      if (cursorCreatedAt) {
        query = query.lt('created_at', cursorCreatedAt);
      }

      const { data, error } = await query;
      if (error) {
        return NextResponse.json({ error: error.message || 'Failed to fetch chats' }, { status: 500 });
      }

      const rows = data || [];
      if (rows.length === 0) break;

      for (const row of rows) {
        const phone = getChatPhone(row);
        if (!phone) continue;
        if (assignedPhoneSet && !assignedPhoneSet.has(phone)) continue;
        if (excludePhoneSet && excludePhoneSet.has(phone)) continue;
        if (searchDigits && !phone.includes(searchDigits)) continue;
        bumpUnreadStreak(
          unreadStreak,
          phone,
          String(row?.direction || ''),
          row?.created_at,
          readMap.get(phone),
          isWhatsAppInboxAutoReplyRow(row),
        );
        if (byPhone.has(phone)) continue;

        byPhone.set(phone, {
          phone,
          last_message_preview: messagePreviewFromRow(row),
          last_message_type: row?.message_type || null,
          last_direction: row?.direction || null,
          last_status: row?.status || null,
          last_message_at: row?.created_at || null,
          wa_line: '6161',
        });

        if (byPhone.size >= limit) break;
      }

      scanned += rows.length;
      const last = rows[rows.length - 1];
      cursorCreatedAt = String(last?.created_at || '').trim() || null;
      if (rows.length < batchSize || !cursorCreatedAt) break;
    }

    const chats = Array.from(byPhone.values()).map(({ _lead_touch, ...chat }) => ({
      ...chat,
      unread_count: unreadCountForChat(chat, unreadStreak, chat.phone, readMap),
      awaiting_reply: finalizeAwaitingReply(unreadStreak, { ...chat, _lead_touch }),
    }));

    const enriched = await enrichChatsWithMembership(db, chats);

    return NextResponse.json({
      success: true,
      chats: enriched,
      count: enriched.length,
      scanned_messages: scanned,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: 'Internal server error', details: error?.message || 'Unknown error' },
      { status: 500 }
    );
  }
}
