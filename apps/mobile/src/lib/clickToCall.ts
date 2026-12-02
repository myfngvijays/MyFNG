import { Alert, Platform } from 'react-native';
import { apiFetch } from './api';
import { getAppVariant } from '../config/appVariant';
import {
  canReturnAfterCall,
  ensureReturnAfterCallPermissions,
  openReturnAfterCallSettings,
  telecallerOutboundCall,
} from './phone';
import { rememberCrmLeadForCallReturn } from './simDial';

function normalizePhone10(raw: unknown): string | null {
  const d = String(raw || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.length >= 10) return d.slice(-10);
  if (d.length >= 8) return d;
  return null;
}

/**
 * Agent tapped Call in the app: open dial pad (Partner) or auto-dial (unified).
 * Web Call opens the lead + dial pad via SIM_DIAL (Partner).
 */
export async function clickToCallCustomer(opts: {
  customerPhone: string | null | undefined;
  leadId?: string | null;
  customerName?: string | null;
  leadNumber?: string | null;
  place?: string | null;
  fallbackToDialer?: boolean;
  silent?: boolean;
}): Promise<{ ok: boolean; error?: string; message?: string; code?: string; sessionId?: string }> {
  const to = normalizePhone10(opts.customerPhone);
  if (!to) {
    Alert.alert('Call', 'Customer phone missing');
    return { ok: false, error: 'Customer phone missing' };
  }

  if (opts.leadId) rememberCrmLeadForCallReturn(String(opts.leadId));

  if (Platform.OS === 'android' && getAppVariant() === 'partner') {
    await ensureReturnAfterCallPermissions();
    if (!(await canReturnAfterCall())) {
      Alert.alert(
        'Back to lead after call',
        'Turn on "Display over other apps" for MyFNG Partner so the app opens again when you cut the call.',
        [
          { text: 'Not now', style: 'cancel' },
          { text: 'Turn on', onPress: () => openReturnAfterCallSettings() },
        ],
      );
    }
  }

  await telecallerOutboundCall(to);

  try {
    await apiFetch('/api/telecaller/click-to-call', {
      method: 'POST',
      body: JSON.stringify({
        to,
        lead_id: opts.leadId || undefined,
        customer_name: opts.customerName || undefined,
        source: 'device',
      }),
    });
  } catch {
    // Dial pad is already open. A missed log should not block the call.
  }

  return { ok: true, message: 'Opening dial pad' };
}