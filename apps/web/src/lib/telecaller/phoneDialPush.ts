import 'server-only';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { sendFcmPush } from '@/lib/push/fcmPush';
import { apnsTopicForStaffDevice } from '@/lib/push/partnerDevice';
import { loadPushFirebaseConfig } from '@/lib/push/firebaseConfigStore';
import {
  logLeadApiRequestActivity,
  publicCrmApiUrl,
  resolveTelecallerDisplayName,
} from '@/lib/telecaller/leadActivityAudit';

/** Same 45s window as /api/telecaller/phone-dial. */
const PUSH_TTL_MS = 45_000;
/** Leave a few seconds of that window for the phone to pick the call up. */
const REUSE_PENDING_MS = 35_000;

type DialPushInput = {
  telecallerId: string;
  to: string;
  leadId?: string | null;
  customerName?: string | null;
  /** Phone already opened the dialer. Only write the lead call log. */
  alreadyDialed?: boolean;
};

export async function sendPhoneDial(input: DialPushInput): Promise<{
  ok: boolean;
  error?: string;
  code?: string;
  message?: string;
  callLogId?: string | null;
}> {
  const to = String(input.to || '').replace(/\D/g, '').slice(-10);
  if (to.length < 8) {
    return { ok: false, error: 'Customer phone is missing', code: 'BAD_PHONE' };
  }

  const { supabaseAdmin } = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return { ok: false, error: 'Call service is not configured', code: 'NO_ADMIN' };
  }

  let leadId = String(input.leadId || '').trim();
  let customerName = String(input.customerName || '').trim();

  const activeCutoff = new Date(Date.now() - 120_000).toISOString();
  const leadLookup = leadId
    ? customerName || input.alreadyDialed
      ? Promise.resolve({ data: null })
      : supabaseAdmin.from('service_leads').select('id, customer_name').eq('id', leadId).maybeSingle()
    : supabaseAdmin
        .from('service_leads')
        .select('id, customer_name')
        .or(`customer_phone.eq.${to},customer_phone.eq.91${to},customer_phone.eq.+91${to}`)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();

  // The telecaller is waiting for the phone to react: read everything at once.
  const [leadRes, activeRes, deviceRes, pushConfig] = await Promise.all([
    leadLookup,
    supabaseAdmin
      .from('telecaller_call_logs')
      .select('id, lead_id, call_status, created_at')
      .eq('telecaller_id', input.telecallerId)
      .eq('phone_number', to)
      .in('call_status', ['DEVICE_PENDING', 'RINGING'])
      .gte('created_at', activeCutoff)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    input.alreadyDialed
      ? Promise.resolve({ data: null })
      : supabaseAdmin
          .from('notification_devices')
          .select('token, device_name')
          .eq('user_id', input.telecallerId)
          .eq('platform', 'FCM')
          .eq('is_active', true)
          .order('last_seen_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
    input.alreadyDialed ? Promise.resolve(undefined) : loadPushFirebaseConfig(),
  ]);

  const leadHit = leadRes.data as { id?: string; customer_name?: string } | null;
  if (leadHit?.id) {
    if (!leadId) leadId = String(leadHit.id);
    if (!customerName) customerName = String(leadHit.customer_name || '');
  }
  const device = deviceRes.data as { token?: string; device_name?: string } | null;
  const activeRow = activeRes.data as {
    id?: string;
    lead_id?: string | null;
    call_status?: string;
    created_at?: string;
  } | null;

  let callLogId: string | null = null;
  let reusedActive = false;
  // A pending row past the phone's window is ignored by the app; start a new one instead.
  const pendingExpired =
    activeRow?.call_status === 'DEVICE_PENDING' &&
    Date.now() - new Date(String(activeRow.created_at)).getTime() > REUSE_PENDING_MS;

  if (pendingExpired && !input.alreadyDialed) {
    await supabaseAdmin
      .from('telecaller_call_logs')
      .update({ call_status: 'CANCELLED', notes: '[Phone dial] Timed out before the phone app opened' })
      .eq('id', String(activeRow?.id))
      .eq('call_status', 'DEVICE_PENDING');
  }

  if (activeRow?.id && !pendingExpired && !input.alreadyDialed) {
    callLogId = String(activeRow.id);
    reusedActive = true;
    if (!leadId && activeRow.lead_id) {
      leadId = String(activeRow.lead_id);
    }
  } else if (leadId) {
    const { data: inserted } = await supabaseAdmin
      .from('telecaller_call_logs')
      .insert({
        lead_id: leadId,
        telecaller_id: input.telecallerId,
        call_type: 'OUTBOUND',
        call_status: input.alreadyDialed ? 'RINGING' : 'DEVICE_PENDING',
        notes: input.alreadyDialed
          ? '[Phone dial] Dialed from the logged-in phone'
          : '[Phone dial] Waiting for the open phone app',
        phone_number: to,
        created_at: new Date().toISOString(),
      })
      .select('id')
      .maybeSingle();
    callLogId = inserted?.id ? String(inserted.id) : null;
  }

  if (input.alreadyDialed) {
    return { ok: true, callLogId, message: 'Opening the phone dialer' };
  }

  // Pressed again: push the same call again so the app shows its lead. The app knows
  // this call_log_id, so a repeat only reopens the lead.
  const token = String(device?.token || '');
  let pushed = false;
  if (token && pushConfig) {
    const deviceName = String(device?.device_name || '');
    const os = /ios|iphone/i.test(deviceName) ? 'ios' : 'android';
    const who = customerName || to;
    const delivery = await sendFcmPush(
      [{
        token,
        title: 'Call customer',
        body: `Calling ${who}`,
        priority: 'high',
        ttlMs: PUSH_TTL_MS,
        os,
        apnsTopic: apnsTopicForStaffDevice(deviceName, pushConfig.ios_bundle_id || 'com.myfng.app'),
        data: {
          kind: 'SIM_DIAL',
          phone: to,
          lead_id: leadId,
          customer_name: customerName,
          call_log_id: callLogId || '',
        },
      }],
      pushConfig,
    );
    pushed = delivery.delivered;
  }

  if (!callLogId && !pushed) {
    return {
      ok: false,
      error: 'Open the MyFNG app on your phone with this same account, then call again.',
      code: token ? 'PUSH_FAILED' : 'PHONE_OFFLINE',
    };
  }

  if (leadId) {
    const agentName = await resolveTelecallerDisplayName(supabaseAdmin, input.telecallerId);
    const ok = pushed || Boolean(callLogId);
    void logLeadApiRequestActivity(leadId, {
      label: 'Click-to-call · dial request',
      url: publicCrmApiUrl('/api/telecaller/click-to-call'),
      httpStatus: ok ? 200 : token ? 502 : 409,
      ok,
      detail: input.alreadyDialed
        ? 'Partner app dial pad opened — connected call tab log alag dikhega'
        : pushed
          ? `Sent to Partner app · ${to} — green call button dabne par hi baat connect hoti hai`
          : 'Waiting for Partner app — abhi connected call nahi',
      by_id: input.telecallerId,
      by_name: agentName || null,
    }).catch(() => undefined);
  }

  return {
    ok: true,
    callLogId,
    message: reusedActive
      ? 'Sent to your phone again — lead and dial pad on the MyFNG app.'
      : 'Opening the lead on your phone with the number on the dial pad. Tap the green call button there.',
  };
}
