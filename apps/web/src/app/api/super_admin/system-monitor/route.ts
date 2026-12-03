import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import {
  getClickToCallConfig,
} from '@/lib/telecaller/clickToCallConfig';
import { evaluateAutoDialWindow } from '@/lib/telecaller/clickToCallHours';
import {
  createHealthAlertTemplate,
  getHealthAlertTemplateStatus,
  sendHealthAlertMessage,
  syncHealthAlertTemplate,
  SYSTEM_HEALTH_ALERT_TEMPLATE,
} from '@/lib/services/systemHealthAlertTemplate';
import { probeOpenAiAdminBillingAccess } from '@/lib/chatbot_v2/openAiOrgUsage';
import { getMisaAiUsdInrRate } from '@/lib/chatbot_v2/misaAiBilling';
import { getOpenAiCreditBalanceStatus } from '@/lib/chatbot_v2/openAiCreditBalance';
import { checkFcmCredentials } from '@/lib/push/fcmHealthCheck';
import { getMcpHttpToken, MCP_PUBLIC_ORIGIN } from '@/lib/mcp/httpAuth';
import { getMetaAdsSettings } from '@/lib/meta-ads/settings';
import { formatAdsCustomerId, getGoogleAdsSettings } from '@/lib/google-ads/settings';
import { listAccessibleCustomerIds } from '@/lib/google-ads/client';
import { getGoogleAdsFundsAlertSnapshot } from '@/lib/google-ads/fundsAlert';
import { getEnabledSystemAlertWhatsAppNumbers } from '@/lib/services/systemAlertWhatsAppNumbers';
import { graphGet } from '@/lib/meta-ads/graph';
import { loadTelecallerLeadsShiftLastRun } from '@/lib/services/telecallerLeadsShiftSummary';
import { getTelecallerLeadsShiftTemplateStatus } from '@/lib/services/telecallerLeadsShiftSummaryTemplate';
import { istDateString } from '@/lib/blog/dailyTopics';
import { overdueSlotIndexes, resolveDailyBlogSchedule } from '@/lib/blog/dailyBlogSlots';
import { automobileNewsSlotsDue } from '@/lib/blog/automobileNewsSlots';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ADMIN_WHATSAPP_NUMBERS = (process.env.SYSTEM_ALERT_WHATSAPP_NUMBERS || '').split(',').filter(Boolean);

type ServiceStatus = 'healthy' | 'degraded' | 'down';

interface HealthCheck {
  name: string;
  category: string;
  status: ServiceStatus;
  responseTime: number;
  message: string;
  reason: string;
  lastChecked: string;
  quickFix?: { label: string; action: string; actionPayload?: Record<string, unknown> } | null;
  details?: Record<string, unknown>;
}

async function assertSuperAdmin(supabase: any) {
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) return { ok: false, status: 401, error: 'Unauthorized' };

  const { data: userData, error: roleError } = await supabase
    .from('users_login')
    .select('id, roles!inner(role_code)')
    .eq('id', user.id)
    .single();
  if (roleError || !userData) return { ok: false, status: 403, error: 'Forbidden' };

  const roleCode = (userData as any).roles?.role_code;
  if (!['SUPER_ADMIN', 'SUB_ADMIN'].includes(roleCode)) {
    return { ok: false, status: 403, error: 'Forbidden - Not super admin' };
  }
  return { ok: true, status: 200, error: null, userProfile: userData };
}

async function checkWithTimeout<T>(fn: () => Promise<T>, timeoutMs = 10000): Promise<T> {
  return Promise.race([
    fn(),
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('Request timed out after ' + timeoutMs + 'ms')), timeoutMs)),
  ]);
}

function getAdminClient() {
  const { supabaseAdmin, error } = getSupabaseAdmin();
  if (error || !supabaseAdmin) {
    return { client: null, configError: error || 'Supabase Admin client not initialized' };
  }
  return { client: supabaseAdmin, configError: null };
}

async function checkDatabase(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();

  if (!client) {
    return {
      name: 'PostgreSQL Database',
      category: 'Database',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'Configuration error',
      reason: `Supabase Admin client could not be created. Error: "${configError}". This means environment variables NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY are missing or invalid in your .env.local file.`,
      quickFix: { label: 'Check Environment Variables', action: 'check-env', actionPayload: { vars: ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'] } },
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { data, error } = await checkWithTimeout(() =>
      client.from('roles').select('id').limit(1)
    );
    const responseTime = Date.now() - start;
    if (error) {
      return {
        name: 'PostgreSQL Database',
        category: 'Database',
        status: 'down',
        responseTime,
        message: `Query failed: ${error.message}`,
        reason: error.code === 'PGRST301' ? 'JWT token expired or invalid. The SUPABASE_SERVICE_ROLE_KEY may be wrong.' :
          error.code === '42P01' ? 'Table "roles" does not exist in the database.' :
          error.code === '57P03' ? 'Database is in recovery mode or shutting down.' :
          `Database returned error code "${error.code || 'unknown'}": ${error.message}. Check if Supabase project is active and DB is not paused.`,
        quickFix: error.code === 'PGRST301' ? { label: 'Verify Service Role Key', action: 'check-env', actionPayload: { vars: ['SUPABASE_SERVICE_ROLE_KEY'] } } : null,
        lastChecked: new Date().toISOString(),
        details: { errorCode: error.code, hint: error.hint },
      };
    }
    return {
      name: 'PostgreSQL Database',
      category: 'Database',
      status: responseTime > 3000 ? 'degraded' : 'healthy',
      responseTime,
      message: responseTime > 3000 ? 'High latency detected' : 'Connected & responsive',
      reason: responseTime > 3000 ? `Response took ${responseTime}ms (threshold: 3000ms). Database may be under heavy load or Supabase project is on free tier with cold starts.` : 'Database query executed successfully within acceptable time.',
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    const responseTime = Date.now() - start;
    return {
      name: 'PostgreSQL Database',
      category: 'Database',
      status: 'down',
      responseTime,
      message: e.message || 'Connection failed',
      reason: e.message?.includes('Timeout') ? `Database did not respond within 10 seconds. Possible causes: Supabase project paused (free tier auto-pause after 1 week), network issues, or database overloaded.` :
        e.message?.includes('fetch') ? 'Network error - cannot reach Supabase servers. Check your internet connection or if Supabase is experiencing an outage.' :
        `Unexpected error: ${e.message}. Check Supabase dashboard for project status.`,
      quickFix: e.message?.includes('Timeout') ? { label: 'Wake Up Database', action: 'wake-db' } : null,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkSupabaseAuth(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();

  if (!client) {
    return {
      name: 'Supabase Auth',
      category: 'Authentication',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'Configuration error',
      reason: `Admin client not available: "${configError}". Auth service requires SUPABASE_SERVICE_ROLE_KEY to access admin functions.`,
      quickFix: { label: 'Check Environment Variables', action: 'check-env', actionPayload: { vars: ['SUPABASE_SERVICE_ROLE_KEY'] } },
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { data, error } = await checkWithTimeout(() =>
      client.auth.admin.listUsers({ page: 1, perPage: 1 })
    );
    const responseTime = Date.now() - start;
    if (error) {
      return {
        name: 'Supabase Auth',
        category: 'Authentication',
        status: 'down',
        responseTime,
        message: `Auth error: ${error.message}`,
        reason: error.message?.includes('not authorized') ? 'Service role key does not have admin access. Verify SUPABASE_SERVICE_ROLE_KEY is the service_role key (not anon key).' :
          `Auth service returned: "${error.message}". The Supabase Auth service may be temporarily unavailable.`,
        quickFix: { label: 'Verify Service Role Key', action: 'check-env', actionPayload: { vars: ['SUPABASE_SERVICE_ROLE_KEY'] } },
        lastChecked: new Date().toISOString(),
      };
    }
    return {
      name: 'Supabase Auth',
      category: 'Authentication',
      status: responseTime > 3000 ? 'degraded' : 'healthy',
      responseTime,
      message: 'Auth service operational',
      reason: responseTime > 3000 ? `Auth response took ${responseTime}ms. Service is slow but functional.` : 'Authentication service responded normally.',
      lastChecked: new Date().toISOString(),
      details: { usersFound: data?.users?.length || 0 },
    };
  } catch (e: any) {
    return {
      name: 'Supabase Auth',
      category: 'Authentication',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Auth check failed',
      reason: e.message?.includes('Timeout') ? 'Auth service did not respond in time. Supabase may be experiencing issues.' :
        `Error: ${e.message}. Check Supabase status page for Auth service availability.`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkSupabaseStorage(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();

  if (!client) {
    return {
      name: 'Supabase Storage',
      category: 'Storage',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'Configuration error',
      reason: `Admin client not available: "${configError}". Storage requires valid Supabase credentials.`,
      quickFix: { label: 'Check Environment Variables', action: 'check-env', actionPayload: { vars: ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'] } },
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { data, error } = await checkWithTimeout(() =>
      client.storage.listBuckets()
    );
    const responseTime = Date.now() - start;
    if (error) {
      return {
        name: 'Supabase Storage',
        category: 'Storage',
        status: 'down',
        responseTime,
        message: `Storage error: ${(error as any).message || error}`,
        reason: `Storage service returned an error. This could be due to invalid credentials or Supabase Storage service being temporarily down.`,
        lastChecked: new Date().toISOString(),
      };
    }
    return {
      name: 'Supabase Storage',
      category: 'Storage',
      status: responseTime > 3000 ? 'degraded' : 'healthy',
      responseTime,
      message: `${data?.length || 0} buckets accessible`,
      reason: 'Storage service is working correctly. All buckets are accessible.',
      lastChecked: new Date().toISOString(),
      details: { bucketCount: data?.length || 0, buckets: data?.map((b: any) => b.name) },
    };
  } catch (e: any) {
    return {
      name: 'Supabase Storage',
      category: 'Storage',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Storage check failed',
      reason: `Storage API call failed: ${e.message}. Check if Supabase project is active.`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkWhatsAppAPI(): Promise<HealthCheck> {
  const start = Date.now();
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const apiUrl = process.env.WHATSAPP_API_URL || 'https://graph.facebook.com/v21.0';

  if (!phoneId || !token) {
    const missing = [];
    if (!phoneId) missing.push('WHATSAPP_PHONE_NUMBER_ID');
    if (!token) missing.push('WHATSAPP_ACCESS_TOKEN');
    return {
      name: 'WhatsApp Business API',
      category: 'Notifications',
      status: 'down',
      responseTime: 0,
      message: 'Configuration missing',
      reason: `Missing environment variables: ${missing.join(', ')}. These are required to connect to WhatsApp Business Cloud API.`,
      quickFix: { label: 'Check Environment Variables', action: 'check-env', actionPayload: { vars: missing } },
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const response = await checkWithTimeout(() =>
      fetch(`${apiUrl}/${phoneId}`, { headers: { Authorization: `Bearer ${token}` } })
    );
    const responseTime = Date.now() - start;
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const errMsg = (body as any)?.error?.message || `HTTP ${response.status}`;
      return {
        name: 'WhatsApp Business API',
        category: 'Notifications',
        status: 'down',
        responseTime,
        message: `API returned ${response.status}`,
        reason: response.status === 401 ? 'Access token expired or invalid. Generate a new token from Meta Business Suite > WhatsApp > API Setup.' :
          response.status === 400 ? `Bad request: ${errMsg}. Phone Number ID may be incorrect.` :
          response.status === 403 ? 'Permission denied. App may not have WhatsApp messaging permission or phone number is not verified.' :
          `WhatsApp API error: ${errMsg}`,
        quickFix: response.status === 401 ? { label: 'Regenerate Token', action: 'external-link', actionPayload: { url: 'https://business.facebook.com/settings/whatsapp-business-accounts' } } : null,
        lastChecked: new Date().toISOString(),
        details: { httpStatus: response.status, apiError: errMsg },
      };
    }
    return {
      name: 'WhatsApp Business API',
      category: 'Notifications',
      status: responseTime > 5000 ? 'degraded' : 'healthy',
      responseTime,
      message: 'WhatsApp API reachable',
      reason: 'WhatsApp Business Cloud API is responding correctly. Messages can be sent.',
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'WhatsApp Business API',
      category: 'Notifications',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'API unreachable',
      reason: e.message?.includes('Timeout') ? 'WhatsApp API did not respond within 10s. Meta servers might be slow or experiencing an outage.' :
        `Network error reaching WhatsApp API: ${e.message}. Check internet connectivity.`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkRazorpay(): Promise<HealthCheck> {
  const start = Date.now();
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret) {
    const missing = [];
    if (!keyId) missing.push('RAZORPAY_KEY_ID');
    if (!keySecret) missing.push('RAZORPAY_KEY_SECRET');
    return {
      name: 'Razorpay Payment Gateway',
      category: 'Payments',
      status: 'down',
      responseTime: 0,
      message: 'Configuration missing',
      reason: `Missing: ${missing.join(', ')}. Get these from Razorpay Dashboard > Settings > API Keys.`,
      quickFix: { label: 'Open Razorpay Dashboard', action: 'external-link', actionPayload: { url: 'https://dashboard.razorpay.com/app/keys' } },
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const response = await checkWithTimeout(() =>
      fetch('https://api.razorpay.com/v1/payments?count=1', {
        headers: { Authorization: `Basic ${auth}` },
      })
    );
    const responseTime = Date.now() - start;
    if (!response.ok && response.status !== 401) {
      return {
        name: 'Razorpay Payment Gateway',
        category: 'Payments',
        status: response.status === 401 ? 'down' : 'down',
        responseTime,
        message: `API returned ${response.status}`,
        reason: response.status === 401 ? 'Invalid API credentials. Key ID or Key Secret is incorrect. Regenerate from Razorpay Dashboard.' :
          response.status === 429 ? 'Rate limited by Razorpay. Too many requests. Wait a few minutes.' :
          `Razorpay returned HTTP ${response.status}. Check Razorpay status page.`,
        quickFix: response.status === 401 ? { label: 'Open Razorpay Keys', action: 'external-link', actionPayload: { url: 'https://dashboard.razorpay.com/app/keys' } } : null,
        lastChecked: new Date().toISOString(),
      };
    }
    return {
      name: 'Razorpay Payment Gateway',
      category: 'Payments',
      status: responseTime > 5000 ? 'degraded' : 'healthy',
      responseTime,
      message: 'Payment gateway accessible',
      reason: 'Razorpay API is responding correctly. Payment processing is functional.',
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'Razorpay Payment Gateway',
      category: 'Payments',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Gateway unreachable',
      reason: e.message?.includes('Timeout') ? 'Razorpay API timeout. Their servers might be slow. Check https://status.razorpay.com' :
        `Cannot reach Razorpay: ${e.message}`,
      quickFix: { label: 'Check Razorpay Status', action: 'external-link', actionPayload: { url: 'https://status.razorpay.com' } },
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkFirebase(): Promise<HealthCheck> {
  const start = Date.now();
  try {
    const result = await checkWithTimeout(() => checkFcmCredentials(), 15000);
    const responseTime = Date.now() - start;
    if (!result.ok) {
      return {
        name: 'Firebase / FCM Admin',
        category: 'Notifications',
        status: 'down',
        responseTime,
        message: result.error || 'FCM credentials invalid',
        reason:
          result.error ||
          'Firebase Admin credentials missing or invalid. Advance Push / scheduled campaigns will fail.',
        quickFix: {
          label: 'Open Firebase Settings',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/advance-notifications?section=firebase' },
        },
        lastChecked: new Date().toISOString(),
        details: {
          projectId: result.projectId,
          credentialsSource: result.credentialsSource,
          clientEmailMasked: result.clientEmailMasked,
        },
      };
    }
    return {
      name: 'Firebase / FCM Admin',
      category: 'Notifications',
      status: responseTime > 8000 ? 'degraded' : 'healthy',
      responseTime,
      message: result.message || 'FCM Admin credentials valid',
      reason: `Push credentials OK via ${result.credentialsSource}. Project: ${result.projectId || 'n/a'}.`,
      lastChecked: new Date().toISOString(),
      details: {
        projectId: result.projectId,
        credentialsSource: result.credentialsSource,
        clientEmailMasked: result.clientEmailMasked,
      },
    };
  } catch (e: any) {
    return {
      name: 'Firebase / FCM Admin',
      category: 'Notifications',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'FCM check failed',
      reason: `Could not verify FCM Admin credentials: ${e.message}`,
      quickFix: {
        label: 'Open Firebase Settings',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/advance-notifications?section=firebase' },
      },
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkPushCampaigns(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Push Campaigns & Segments',
      category: 'Notifications',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify push campaign tables: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const [segments, campaigns, dueStuck] = await Promise.all([
      client.from('push_saved_segments').select('id', { count: 'exact', head: true }),
      client.from('push_scheduled_campaigns').select('id', { count: 'exact', head: true }),
      client
        .from('push_scheduled_campaigns')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'scheduled')
        .lt('scheduled_at', new Date(Date.now() - 30 * 60 * 1000).toISOString()),
    ]);
    const responseTime = Date.now() - start;

    if (segments.error || campaigns.error) {
      const msg = segments.error?.message || campaigns.error?.message || 'Missing tables';
      const missing = /does not exist|relation|42P01|PGRST205/i.test(msg);
      return {
        name: 'Push Campaigns & Segments',
        category: 'Notifications',
        status: 'down',
        responseTime,
        message: missing ? 'Migration not applied' : `Query failed: ${msg}`,
        reason: missing
          ? 'Tables push_saved_segments / push_scheduled_campaigns missing. Run database/294_push_campaigns_segments_schedule.sql'
          : msg,
        quickFix: {
          label: 'Open Campaigns',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/advance-notifications?section=campaigns' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    const stuck = dueStuck.count || 0;
    return {
      name: 'Push Campaigns & Segments',
      category: 'Notifications',
      status: stuck > 0 ? 'degraded' : 'healthy',
      responseTime,
      message:
        stuck > 0
          ? `${stuck} scheduled campaign(s) overdue`
          : `${campaigns.count || 0} campaigns · ${segments.count || 0} segments`,
      reason:
        stuck > 0
          ? `${stuck} campaign(s) are still "scheduled" more than 30 minutes past due. /api/cron/scheduled-push is not being called, so nothing leaves the queue. Use Send now on Campaigns. Auto-send only covers campaigns due within the last 6 hours.`
          : 'Push campaign + segment tables are available.',
      quickFix:
        stuck > 0
          ? {
              label: 'Open Campaigns',
              action: 'internal-link',
              actionPayload: { url: '/dashboard/super_admin/advance-notifications?section=campaigns' },
            }
          : null,
      lastChecked: new Date().toISOString(),
      details: {
        campaigns: campaigns.count || 0,
        segments: segments.count || 0,
        overdueScheduled: stuck,
      },
    };
  } catch (e: any) {
    return {
      name: 'Push Campaigns & Segments',
      category: 'Notifications',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Check failed',
      reason: `Push campaigns health check failed: ${e.message}`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkPushDevices(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Push Device Registry',
      category: 'Notifications',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify notification_devices: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { count, error } = await client
      .from('notification_devices')
      .select('id', { count: 'exact', head: true });
    const responseTime = Date.now() - start;
    if (error) {
      return {
        name: 'Push Device Registry',
        category: 'Notifications',
        status: 'down',
        responseTime,
        message: error.message,
        reason: 'notification_devices table missing or inaccessible. Mobile push targeting will fail.',
        lastChecked: new Date().toISOString(),
      };
    }
    const devices = count || 0;
    return {
      name: 'Push Device Registry',
      category: 'Notifications',
      status: devices === 0 ? 'degraded' : 'healthy',
      responseTime,
      message: devices === 0 ? 'No registered devices' : `${devices.toLocaleString('en-IN')} devices registered`,
      reason:
        devices === 0
          ? 'No rows in notification_devices. App installs may not be registering FCM tokens.'
          : 'Device registry is readable for Advance Push targeting.',
      lastChecked: new Date().toISOString(),
      details: { devices },
    };
  } catch (e: any) {
    return {
      name: 'Push Device Registry',
      category: 'Notifications',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Check failed',
      reason: `Push devices check failed: ${e.message}`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkWalletSystem(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Wallet System',
      category: 'Commerce',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify wallet tables: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const [{ count, error }, overrideSetting, autoCouponSetting, overrideUsageSetting] =
      await Promise.all([
      client.from('wallet_transactions').select('id', { count: 'exact', head: true }),
      client
        .from('system_settings')
        .select('setting_value')
        .eq('setting_key', 'wallet_welcome_bonus_phone_overrides')
        .maybeSingle(),
      client
        .from('system_settings')
        .select('setting_value')
        .eq('setting_key', 'wallet_welcome_bonus_auto_coupon_id')
        .maybeSingle(),
      client
        .from('system_settings')
        .select('setting_value')
        .eq('setting_key', 'wallet_welcome_bonus_override_usage')
        .maybeSingle(),
    ]);
    const responseTime = Date.now() - start;
    if (error) {
      return {
        name: 'Wallet System',
        category: 'Commerce',
        status: 'down',
        responseTime,
        message: error.message,
        reason: 'wallet_transactions table missing or inaccessible. Wallet credit/debit & welcome bonus will fail.',
        quickFix: {
          label: 'Open Wallet Credits',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/wallet-credits?section=history' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    let phoneOverrides = 0;
    try {
      const parsed = JSON.parse(String(overrideSetting.data?.setting_value || '[]'));
      phoneOverrides = Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      phoneOverrides = 0;
    }

    const autoCouponId = String(autoCouponSetting.data?.setting_value || '').trim();
    let autoCouponOk = !autoCouponId;
    let autoCouponLabel = 'no auto coupon';
    if (autoCouponId) {
      const { data: couponRow, error: couponErr } = await client
        .from('coupons')
        .select('id, code, is_active')
        .eq('id', autoCouponId)
        .maybeSingle();
      if (couponErr || !couponRow?.id) {
        autoCouponOk = false;
        autoCouponLabel = 'auto coupon missing';
      } else if (couponRow.is_active === false) {
        autoCouponOk = false;
        autoCouponLabel = `${couponRow.code || 'coupon'} inactive`;
      } else {
        autoCouponOk = true;
        autoCouponLabel = `auto ${couponRow.code || 'coupon'}`;
      }
    }

    let overrideUsageEnabled = false;
    try {
      const parsed = JSON.parse(String(overrideUsageSetting.data?.setting_value || '{}'));
      overrideUsageEnabled = Boolean(parsed?.enabled);
    } catch {
      overrideUsageEnabled = false;
    }

    const status =
      phoneOverrides > 0 && autoCouponId && !autoCouponOk ? 'degraded' : 'healthy';

    return {
      name: 'Wallet System',
      category: 'Commerce',
      status,
      responseTime,
      message: `${(count || 0).toLocaleString('en-IN')} txns · ${phoneOverrides} welcome phone overrides · ${autoCouponLabel}${overrideUsageEnabled ? ' · special usage ON' : ''}`,
      reason:
        status === 'degraded'
          ? 'Welcome override auto-coupon is configured but missing/inactive — My Coupons assign will fail for listed phones.'
          : 'Wallet ledger is accessible for credits, debits, referral rewards, and expiry push cron.',
      quickFix: {
        label: 'Open Wallet Logic',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/wallet-logic' },
      },
      lastChecked: new Date().toISOString(),
      details: {
        transactions: count || 0,
        welcomePhoneOverrides: phoneOverrides,
        welcomeAutoCouponId: autoCouponId || null,
        welcomeAutoCouponOk: autoCouponOk,
        welcomeOverrideUsageEnabled: overrideUsageEnabled,
      },
    };
  } catch (e: any) {
    return {
      name: 'Wallet System',
      category: 'Commerce',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Check failed',
      reason: `Wallet health check failed: ${e.message}`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkAdvanceCoupons(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Advance Coupons',
      category: 'Commerce',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify coupons table: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const [all, active, installWallet] = await Promise.all([
      client.from('coupons').select('id', { count: 'exact', head: true }),
      client.from('coupons').select('id', { count: 'exact', head: true }).eq('is_active', true),
      client
        .from('coupons')
        .select('id', { count: 'exact', head: true })
        .eq('is_active', true)
        .in('coupon_type_slug', ['festival', 'society', 'cashback', 'welcome', 'corporate', 'loyalty', 'flat'])
        .eq('discount_mode', 'AMOUNT'),
    ]);
    const responseTime = Date.now() - start;
    if (all.error) {
      return {
        name: 'Advance Coupons',
        category: 'Commerce',
        status: 'down',
        responseTime,
        message: all.error.message,
        reason: 'coupons table missing or inaccessible. Advance Coupon Management will fail.',
        quickFix: {
          label: 'Open Coupons',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/advance-coupons' },
        },
        lastChecked: new Date().toISOString(),
      };
    }
    return {
      name: 'Advance Coupons',
      category: 'Commerce',
      status: 'healthy',
      responseTime,
      message: `${active.count || 0} active / ${all.count || 0} total · ${installWallet.error ? 0 : installWallet.count || 0} first-login wallet coupons`,
      reason: 'Coupon catalog is readable for Advance Coupons, bookings, first-login wallet codes, and push targeting.',
      lastChecked: new Date().toISOString(),
      details: {
        total: all.count || 0,
        active: active.count || 0,
        installWallet: installWallet.error ? 0 : installWallet.count || 0,
      },
    };
  } catch (e: any) {
    return {
      name: 'Advance Coupons',
      category: 'Commerce',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Check failed',
      reason: `Coupons health check failed: ${e.message}`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkLinkManager(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Link Manager',
      category: 'Commerce',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify managed_short_links table: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const [links, clicks, advancedCol, apiKeySetting] = await Promise.all([
      client.from('managed_short_links').select('id', { count: 'exact', head: true }),
      client.from('managed_short_link_clicks').select('id', { count: 'exact', head: true }),
      client.from('managed_short_links').select('id, enable_landing, password_hash').limit(1),
      client
        .from('system_settings')
        .select('setting_value')
        .eq('setting_key', 'link_manager_api_key')
        .maybeSingle(),
    ]);
    const responseTime = Date.now() - start;
    if (links.error) {
      return {
        name: 'Link Manager',
        category: 'Commerce',
        status: 'down',
        responseTime,
        message: links.error.message,
        reason: 'managed_short_links table missing. Run migration 303_managed_short_links.sql.',
        quickFix: {
          label: 'Open Link Manager',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/link-manager' },
        },
        lastChecked: new Date().toISOString(),
      };
    }
    if (clicks.error) {
      return {
        name: 'Link Manager',
        category: 'Commerce',
        status: 'degraded',
        responseTime,
        message: 'Links OK, click events table issue',
        reason: clicks.error.message,
        quickFix: {
          label: 'Open Link Manager',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/link-manager' },
        },
        lastChecked: new Date().toISOString(),
      };
    }
    const advancedReady = !advancedCol.error;
    const apiKeyConfigured = Boolean(String(apiKeySetting.data?.setting_value || '').trim());
    const status = advancedReady ? 'healthy' : 'degraded';
    return {
      name: 'Link Manager',
      category: 'Commerce',
      status,
      responseTime,
      message: `${links.count || 0} links · ${clicks.count || 0} clicks · advanced ${advancedReady ? 'ON' : 'needs 312'} · API key ${apiKeyConfigured ? 'set' : 'off'}`,
      reason: advancedReady
        ? 'Advanced short links: device/geo/AB, password, landing, OG, webhooks, /s/{code} + /l/{code}.'
        : 'Base Link Manager OK. Run database/312_managed_short_links_advanced.sql for advanced fields.',
      quickFix: {
        label: 'Open Link Manager',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/link-manager' },
      },
      lastChecked: new Date().toISOString(),
      details: {
        links: links.count || 0,
        clicks: clicks.count || 0,
        advancedReady,
        apiKeyConfigured,
      },
    };
  } catch (e: any) {
    return {
      name: 'Link Manager',
      category: 'Commerce',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Check failed',
      reason: `Link Manager health check failed: ${e.message}`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkSmartTools(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Smart Tools',
      category: 'Operations',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify smart_tools table: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { data, error, count } = await client
      .from('smart_tools')
      .select('tool_id, allowed_phones', { count: 'exact' })
      .limit(20);
    const responseTime = Date.now() - start;

    if (error) {
      const msg = String(error.message || '');
      const missingPhones = /allowed_phones/i.test(msg);
      const missingTable = /does not exist|42P01|PGRST205/i.test(msg);
      return {
        name: 'Smart Tools',
        category: 'Operations',
        status: 'down',
        responseTime,
        message: msg || 'smart_tools query failed',
        reason: missingPhones
          ? 'allowed_phones column missing. Run migration 306_smart_tools_allowed_phones.sql.'
          : missingTable
            ? 'smart_tools table missing. Run migration 235_smart_tools_handler.sql (+ 236, 306).'
            : msg,
        quickFix: {
          label: 'Open Smart Tools',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/smart-tools' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    const phoneUnlocks = (data || []).reduce((sum: number, row: any) => {
      const phones = Array.isArray(row?.allowed_phones) ? row.allowed_phones.length : 0;
      return sum + phones;
    }, 0);

    return {
      name: 'Smart Tools',
      category: 'Operations',
      status: 'healthy',
      responseTime,
      message: `${count || 0} tools · ${phoneUnlocks} phone unlocks`,
      reason: 'Mobile Smart Tools config with membership + manual phone unlock.',
      quickFix: {
        label: 'Open Smart Tools',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/smart-tools' },
      },
      lastChecked: new Date().toISOString(),
      details: { tools: count || 0, phoneUnlocks },
    };
  } catch (e: any) {
    return {
      name: 'Smart Tools',
      category: 'Operations',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Check failed',
      reason: `Smart Tools health check failed: ${e.message}`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkUniversalLink(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Universal Link',
      category: 'Commerce',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify app download tracking: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const [tableCheck, recentEvents] = await Promise.all([
      client.from('customer_analytics_events').select('id', { count: 'exact', head: true }),
      client
        .from('customer_analytics_events')
        .select('id', { count: 'exact', head: true })
        .eq('event_name', 'app_download_link_click')
        .gte('created_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()),
    ]);
    const responseTime = Date.now() - start;

    if (tableCheck.error) {
      return {
        name: 'Universal Link',
        category: 'Commerce',
        status: 'down',
        responseTime,
        message: tableCheck.error.message,
        reason: 'customer_analytics_events table missing. Run migration 141_customer_profile_modules.sql.',
        quickFix: {
          label: 'Open Universal Link',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/universal-link' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    if (recentEvents.error) {
      return {
        name: 'Universal Link',
        category: 'Commerce',
        status: 'degraded',
        responseTime,
        message: 'Analytics table OK, event query issue',
        reason: recentEvents.error.message,
        quickFix: {
          label: 'Open Universal Link',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/universal-link' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    return {
      name: 'Universal Link',
      category: 'Commerce',
      status: 'healthy',
      responseTime,
      message: `${recentEvents.count || 0} app download opens in last 30 days`,
      reason: '/go/myfngapp smart redirect with iOS/Android tracking via customer_analytics_events.',
      quickFix: {
        label: 'Open Universal Link',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/universal-link' },
      },
      lastChecked: new Date().toISOString(),
      details: { events_30d: recentEvents.count || 0 },
    };
  } catch (e: any) {
    return {
      name: 'Universal Link',
      category: 'Commerce',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Check failed',
      reason: `Universal Link health check failed: ${e.message}`,
      lastChecked: new Date().toISOString(),
    };
  }
}

/** iOS AASA + Android assetlinks for Refer & Rise /refer/* deep links. */
async function checkAppAssociationFiles(): Promise<HealthCheck> {
  const start = Date.now();
  const origin = (process.env.NEXT_PUBLIC_SITE_URL || 'https://myfng.in').replace(/\/$/, '');
  const aasaUrl = `${origin}/.well-known/apple-app-site-association`;
  const assetlinksUrl = `${origin}/.well-known/assetlinks.json`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const [aasaRes, assetsRes] = await Promise.all([
      fetch(aasaUrl, { signal: controller.signal, cache: 'no-store' }),
      fetch(assetlinksUrl, { signal: controller.signal, cache: 'no-store' }),
    ]);
    clearTimeout(timer);

    const aasaText = aasaRes.ok ? await aasaRes.text() : '';
    const assetsJson = assetsRes.ok ? await assetsRes.json().catch(() => null) : null;
    const hasRefer =
      aasaText.includes('/refer/*') || aasaText.includes('"/refer');
    const hasAppId = aasaText.includes('JUN6TX4JD3.com.myfng.app');
    const fingerprints = Array.isArray(assetsJson)
      ? (assetsJson[0]?.target?.sha256_cert_fingerprints as string[] | undefined) || []
      : [];

    if (!aasaRes.ok || !hasRefer || !hasAppId) {
      return {
        name: 'App Deep Links (AASA)',
        category: 'Operations',
        status: 'down',
        responseTime: Date.now() - start,
        message: !aasaRes.ok ? `AASA HTTP ${aasaRes.status}` : 'AASA missing /refer or appID',
        reason: `Host AASA at ${aasaUrl} with appID JUN6TX4JD3.com.myfng.app and path /refer/*.`,
        quickFix: {
          label: 'Refer Deep Links admin',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/refer-and-rise' },
        },
        lastChecked: new Date().toISOString(),
        details: { aasaUrl, status: aasaRes.status },
      };
    }

    if (!assetsRes.ok) {
      return {
        name: 'App Deep Links (AASA)',
        category: 'Operations',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'iOS AASA OK · Android assetlinks missing',
        reason: `Serve ${assetlinksUrl} and set ANDROID_APP_LINK_SHA256 for App Links verification.`,
        lastChecked: new Date().toISOString(),
      };
    }

    if (!fingerprints.length) {
      return {
        name: 'App Deep Links (AASA)',
        category: 'Operations',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'iOS AASA OK · Android fingerprints not set',
        reason:
          'Set env ANDROID_APP_LINK_SHA256 (Play App Signing SHA-256) so Android App Links auto-verify.',
        lastChecked: new Date().toISOString(),
        details: { aasaUrl, assetlinksUrl },
      };
    }

    return {
      name: 'App Deep Links (AASA)',
      category: 'Operations',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: 'AASA + assetlinks OK (/refer/*)',
      reason: 'iOS Universal Links and Android App Links association files are reachable.',
      lastChecked: new Date().toISOString(),
      details: { aasaUrl, assetlinksUrl, fingerprints: fingerprints.length },
    };
  } catch (e: any) {
    return {
      name: 'App Deep Links (AASA)',
      category: 'Operations',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'AASA check failed',
      reason: 'Could not fetch association files (timeout or network).',
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkTelecallerLeadWhatsApp(): Promise<HealthCheck> {
  const start = Date.now();
  try {
    const {
      getTelecallerNewLeadWhatsAppSettings,
      getTelecallerNewLeadTemplateStatus,
      TELECALLER_NEW_LEAD_TEMPLATE,
    } = await import('@/lib/services/telecallerNewLeadWhatsApp');
    const {
      getTelecallerFullBookingTemplateStatus,
      TELECALLER_FULL_BOOKING_TEMPLATE,
    } = await import('@/lib/services/telecallerFullBookingWhatsApp');

    const [settings, templateStatus, fullBookingStatus] = await Promise.all([
      getTelecallerNewLeadWhatsAppSettings(),
      getTelecallerNewLeadTemplateStatus(),
      getTelecallerFullBookingTemplateStatus(),
    ]);

    if (!settings.enabled) {
      return {
        name: 'Telecaller Lead WhatsApp',
        category: 'Notifications',
        status: 'healthy',
        responseTime: Date.now() - start,
        message: 'WhatsApp new-lead alerts disabled',
        reason: 'Enable under Telecaller Distribution → WhatsApp Alerts when ready.',
        quickFix: {
          label: 'Open WhatsApp Alerts',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/telecaller-distribution' },
        },
        lastChecked: new Date().toISOString(),
        details: { enabled: false, template: TELECALLER_NEW_LEAD_TEMPLATE.template_name },
      };
    }

    if (!templateStatus.canSendTemplate || !fullBookingStatus.canSendTemplate) {
      const categoryNote =
        templateStatus.metaCategory && templateStatus.metaCategory !== 'UTILITY'
          ? ` Meta category is ${templateStatus.metaCategory} (need UTILITY).`
          : '';
      const missingFull = !fullBookingStatus.canSendTemplate
        ? ` App/Web booking template ${TELECALLER_FULL_BOOKING_TEMPLATE.template_name}=${fullBookingStatus.metaStatus || 'missing'}.`
        : '';
      return {
        name: 'Telecaller Lead WhatsApp',
        category: 'Notifications',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: `Enabled but template ${templateStatus.metaStatus || 'missing'}`,
        reason: `Create/approve Meta UTILITY templates: ${TELECALLER_NEW_LEAD_TEMPLATE.template_name} (assign) and ${TELECALLER_FULL_BOOKING_TEMPLATE.template_name} (full booking).${missingFull}${categoryNote}`,
        quickFix: {
          label: 'Fix WhatsApp Alerts',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/telecaller-distribution' },
        },
        lastChecked: new Date().toISOString(),
        details: { enabled: true, templateStatus, fullBookingStatus },
      };
    }

    return {
      name: 'Telecaller Lead WhatsApp',
      category: 'Notifications',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: 'Lead + full-booking WhatsApp alerts ready',
      reason: 'Toggle ON; assign + full App/Web booking templates approved on Meta.',
      quickFix: {
        label: 'WhatsApp Alerts',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/telecaller-distribution' },
      },
      lastChecked: new Date().toISOString(),
      details: {
        enabled: true,
        assign_template: TELECALLER_NEW_LEAD_TEMPLATE.template_name,
        full_booking_template: TELECALLER_FULL_BOOKING_TEMPLATE.template_name,
      },
    };
  } catch (e: any) {
    return {
      name: 'Telecaller Lead WhatsApp',
      category: 'Notifications',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Check failed',
      reason: 'Could not verify telecaller WhatsApp lead alert settings.',
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkTelecallerCrmPermissions(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Telecaller CRM Permissions',
      category: 'Operations',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify telecaller_permission_templates: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const [templates, columnProbe] = await Promise.all([
      client
        .from('telecaller_permission_templates')
        .select('id', { count: 'exact', head: true })
        .eq('is_active', true),
      client.from('users_login').select('crm_permission_template_id').limit(1),
    ]);
    const responseTime = Date.now() - start;
    const err = templates.error || columnProbe.error;
    if (err) {
      const missing =
        err.code === '42P01' ||
        String(err.message || '').includes('does not exist') ||
        String(err.message || '').includes('crm_permission_template');
      return {
        name: 'Telecaller CRM Permissions',
        category: 'Operations',
        status: 'down',
        responseTime,
        message: missing ? 'Migration not applied' : err.message,
        reason: missing
          ? 'Run database/313_telecaller_crm_permissions.sql — Lead Manager cannot assign caller access templates.'
          : `Permission templates inaccessible: ${err.message}`,
        quickFix: {
          label: 'Open LM Team',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/lead_manager/team' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    const count = templates.count || 0;
    return {
      name: 'Telecaller CRM Permissions',
      category: 'Operations',
      status: count > 0 ? 'healthy' : 'degraded',
      responseTime,
      message:
        count > 0
          ? `${count} active permission template(s)`
          : 'Table OK but no templates seeded',
      reason:
        count > 0
          ? 'TeleCRM-style caller access templates ready for Lead Manager Team page.'
          : 'Re-run 313 seed or create a Default Caller template on Team → Permission templates.',
      quickFix: {
        label: 'Manage templates',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/lead_manager/team' },
      },
      lastChecked: new Date().toISOString(),
      details: { templates: count },
    };
  } catch (e: any) {
    return {
      name: 'Telecaller CRM Permissions',
      category: 'Operations',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Check failed',
      reason: `CRM permissions health check failed: ${e.message}`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkRsaLeads(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'RSA Leads',
      category: 'Operations',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify rsa_leads: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const [active, recentErr] = await Promise.all([
      client
        .from('rsa_leads')
        .select('id', { count: 'exact', head: true })
        .eq('delete_status', false)
        .not('lead_status', 'in', '(completed,cancelled,closed)'),
      client.from('rsa_leads').select('id', { count: 'exact', head: true }).limit(1),
    ]);
    const responseTime = Date.now() - start;
    const err = active.error || recentErr.error;
    if (err) {
      return {
        name: 'RSA Leads',
        category: 'Operations',
        status: 'down',
        responseTime,
        message: err.message,
        reason: 'rsa_leads table missing or inaccessible. RSA dashboard / roadside ops will fail.',
        quickFix: {
          label: 'Open RSA',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/rsa' },
        },
        lastChecked: new Date().toISOString(),
      };
    }
    return {
      name: 'RSA Leads',
      category: 'Operations',
      status: 'healthy',
      responseTime,
      message: `${active.count || 0} active RSA leads`,
      reason: 'RSA leads table is accessible for Super Admin RSA module.',
      lastChecked: new Date().toISOString(),
      details: { active: active.count || 0 },
    };
  } catch (e: any) {
    return {
      name: 'RSA Leads',
      category: 'Operations',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Check failed',
      reason: `RSA health check failed: ${e.message}`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkFeatureCrons(): Promise<HealthCheck> {
  const start = Date.now();
  const cronSecret = Boolean(process.env.CRON_SECRET || process.env.CRON_SECRET_TOKEN);
  const knownCrons = [
    '/api/cron/scheduled-push',
    '/api/cron/wallet-welcome-expiry-push',
    '/api/cron/whatsapp-agents',
    '/api/cron/whatsapp-automation',
    '/api/cron/telecaller-leads-shift-summary',
    '/api/cron/telecrm-push',
    '/api/cron/notifications?task=followup_reminder',
    '/api/cron/notifications?task=purge_old',
    '/api/cron/smartflo-recordings',
    '/api/cron/auto-dial-fresh-hours',
    '/api/cron/crm-ml-dl',
    '/api/cron/openai-balance-alert',
    '/api/cron/google-ads-funds-alert',
    '/api/cron/daily-blog',
    '/api/cron/automobile-news',
    '/api/cron/competitor-seo',
  ];

  if (!cronSecret) {
    return {
      name: 'Feature Cron Secrets',
      category: 'Background Jobs',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'CRON_SECRET not set',
      reason:
        'CRON_SECRET missing. Vercel crons for scheduled-push, wallet expiry push, WhatsApp agents may be rejected or insecure.',
      quickFix: {
        label: 'Check Environment Variables',
        action: 'check-env',
        actionPayload: { vars: ['CRON_SECRET'] },
      },
      lastChecked: new Date().toISOString(),
      details: { crons: knownCrons },
    };
  }

  return {
    name: 'Feature Cron Secrets',
    category: 'Background Jobs',
    status: 'healthy',
    responseTime: Date.now() - start,
    message: 'CRON_SECRET configured',
    reason: `Cron auth present for feature jobs including scheduled-push and wallet-welcome-expiry-push (${knownCrons.length} tracked paths).`,
    lastChecked: new Date().toISOString(),
    details: { crons: knownCrons },
  };
}

async function checkDailyBlog(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  const openAi = Boolean(String(process.env.OPENAI_API_KEY || '').trim());

  if (!client) {
    return {
      name: 'Daily Blog Auto-Post',
      category: 'Background Jobs',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify daily blog settings: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    let settingsRes = await client
      .from('daily_blog_settings')
      .select('enabled, last_run_at, last_status, last_error, last_blog_id, posts_per_day, post_times')
      .eq('id', 1)
      .maybeSingle();
    if (settingsRes.error && /posts_per_day|post_times/i.test(settingsRes.error.message || '')) {
      settingsRes = await client
        .from('daily_blog_settings')
        .select('enabled, last_run_at, last_status, last_error, last_blog_id')
        .eq('id', 1)
        .maybeSingle();
    }
    const { data, error } = settingsRes;
    const responseTime = Date.now() - start;

    if (error) {
      const missing = /does not exist|relation|42P01|PGRST205/i.test(error.message || '');
      return {
        name: 'Daily Blog Auto-Post',
        category: 'Background Jobs',
        status: missing ? 'degraded' : 'down',
        responseTime,
        message: missing ? 'Migration not applied' : error.message,
        reason: missing
          ? 'Table daily_blog_settings missing. Run database/365_daily_blog_auto_post.sql'
          : error.message,
        quickFix: {
          label: 'Open Blogs',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/digital_marketing/blogs' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    if (!openAi) {
      return {
        name: 'Daily Blog Auto-Post',
        category: 'Background Jobs',
        status: 'degraded',
        responseTime,
        message: 'OPENAI_API_KEY missing',
        reason: 'Daily auto-blog generate needs OPENAI_API_KEY.',
        quickFix: {
          label: 'Check Environment Variables',
          action: 'check-env',
          actionPayload: { vars: ['OPENAI_API_KEY'] },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    let crononJob: { jobname?: string; schedule?: string; active?: boolean } | null = null;
    try {
      const cronRes = await client
        .schema('cron')
        .from('job')
        .select('jobname, schedule, active')
        .eq('jobname', 'daily-blog-auto-post')
        .maybeSingle();
      if (!cronRes.error && cronRes.data) crononJob = cronRes.data as any;
    } catch {
      crononJob = null;
    }

    const failed = String(data?.last_status || '') === 'failed';
    const enabled = data?.enabled !== false;
    const schedule = resolveDailyBlogSchedule(data);
    let postedIndexes: number[] = [];
    try {
      let runsRes = await client
        .from('daily_blog_runs')
        .select('status, slot_index')
        .eq('run_date', istDateString());
      if (runsRes.error) {
        runsRes = await client
          .from('daily_blog_runs')
          .select('status')
          .eq('run_date', istDateString());
      }
      postedIndexes = (runsRes.data || [])
        .filter((row: any) => row.status === 'success')
        .map((row: any, idx: number) => Number(row.slot_index || idx + 1));
    } catch {
      postedIndexes = [];
    }
    const overdue = overdueSlotIndexes(schedule, postedIndexes);
    const missedToday = enabled && overdue.length > 0;
    const crononMissing = crononJob == null;
    const crononOff = crononJob?.active === false;
    const crononHourly = !crononJob?.schedule || /^\d+ \* \* \* \*$/.test(String(crononJob.schedule));
    const crononNarrow = Boolean(crononJob) && !crononHourly && schedule.posts_per_day > 1;
    let logsMissing = false;
    let cronAuthDenied = false;
    let missedRecentDays = 0;
    try {
      const logsRes = await client.from('daily_blog_cron_logs').select('id', { count: 'exact', head: true });
      logsMissing = Boolean(logsRes.error && /does not exist|relation|42P01|PGRST205/i.test(logsRes.error.message || ''));
      if (!logsRes.error) {
        const recentAuth = await client
          .from('daily_blog_cron_logs')
          .select('reason, created_at')
          .eq('reason', 'cron_auth_denied')
          .gte('created_at', new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString())
          .limit(3);
        cronAuthDenied = (recentAuth.data || []).length >= 2;
      }
    } catch {
      logsMissing = true;
    }
    try {
      const since = new Date(Date.now() - 3 * 86400000).toISOString();
      const blogsRes = await client
        .from('blogs')
        .select('published_at, seo_data')
        .eq('status', 'published')
        .gte('published_at', since)
        .limit(40);
      const byDay = new Map<string, number>();
      for (const row of blogsRes.data || []) {
        const seo = (row as any)?.seo_data || {};
        if (!seo.ai_daily_post || seo.ai_batch_post) continue;
        const day = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date(String((row as any).published_at)));
        byDay.set(day, (byDay.get(day) || 0) + 1);
      }
      const todayIst = istDateString();
      for (let i = 1; i <= 2; i += 1) {
        const d = new Date();
        d.setUTCDate(d.getUTCDate() - i);
        const key = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(d);
        if (key === todayIst) continue;
        if ((byDay.get(key) || 0) < schedule.posts_per_day) missedRecentDays += 1;
      }
    } catch {
      missedRecentDays = 0;
    }
    const unhealthy = failed || missedToday || crononMissing || crononOff || crononNarrow || missedRecentDays > 0 || cronAuthDenied;
    return {
      name: 'Daily Blog Auto-Post',
      category: 'Background Jobs',
      status: unhealthy ? 'degraded' : 'healthy',
      responseTime,
      message: cronAuthDenied
        ? 'Hourly blog cron is getting Unauthorized'
        : crononMissing
        ? 'Cronon job missing'
        : crononOff
          ? 'Cronon job paused'
          : crononNarrow
            ? 'Cronon still uses the old 10:00–4:00 window'
            : missedToday
              ? `${overdue.length} daily slot${overdue.length > 1 ? 's' : ''} missing (${schedule.label})`
              : missedRecentDays > 0
                ? `${missedRecentDays} recent day${missedRecentDays > 1 ? 's' : ''} under-posted`
                : failed
                  ? 'Last daily blog run failed'
                  : enabled
                    ? `Scheduled ${schedule.posts_per_day} blog${schedule.posts_per_day > 1 ? 's' : ''} · ${schedule.label}`
                    : 'Auto-post paused',
      reason: cronAuthDenied
        ? 'Cronon is calling /api/cron/daily-blog with the wrong CRON_SECRET, so today’s slots never post. Fix the Bearer secret, then the next hourly tick will post only today’s due IST slots.'
        : crononMissing
        ? 'Supabase Cronon has no daily-blog-auto-post job. Other live crons (WhatsApp, health) run from Cronon. Run database/368_daily_blog_pg_cron.sql in SQL Editor.'
        : crononOff
          ? 'Supabase Cronon job daily-blog-auto-post is inactive. Enable it on Integrations → Cronon.'
          : crononNarrow
            ? 'Admin can now set 1–5 IST slot times. Unschedule daily-blog-auto-post and run database/368_daily_blog_pg_cron.sql so it fires hourly (`30 * * * *`).'
            : missedToday
              ? `No successful post for due slot(s) ${overdue.join(', ')} on ${istDateString()}. Open Auto-post logs for skip/fail reasons. Use Post now for missed slots.`
              : missedRecentDays > 0
                ? 'One or more of the last 2 IST days posted fewer blogs than the schedule. Open Auto-post logs.'
                : failed
                  ? String(data?.last_error || 'Last daily blog run failed. Check Auto-post logs.')
                  : enabled
                    ? `Supabase Cronon job daily-blog-auto-post hits /api/cron/daily-blog hourly. Catch-up also runs from cart cron even if WhatsApp cart reminders are paused. Logs: Digital Marketing → Auto-post logs.`
                    : 'Daily blog setting is off. Enable it from Digital Marketing → Blogs.',
      quickFix: {
        label: 'Open auto-post logs',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/digital_marketing/blogs/auto-post-logs' },
      },
      lastChecked: new Date().toISOString(),
      details: {
        enabled,
        last_run_at: data?.last_run_at || null,
        last_status: data?.last_status || null,
        last_blog_id: data?.last_blog_id || null,
        posts_per_day: schedule.posts_per_day,
        post_times: schedule.times,
        posted_today: postedIndexes.length,
        missed_today: missedToday,
        overdue_slots: overdue,
        cronon_job: crononJob?.jobname || null,
        cronon_schedule: crononJob?.schedule || null,
        cronon_active: crononJob?.active ?? null,
        cron_logs_table: logsMissing ? 'missing' : 'ok',
        cron_auth_denied: cronAuthDenied,
        missed_recent_days: missedRecentDays,
      },
    };
  } catch (e: any) {
    return {
      name: 'Daily Blog Auto-Post',
      category: 'Background Jobs',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Check failed',
      reason: `Daily blog health check failed: ${e.message}`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkWorkshopListing(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Workshop listing toggle',
      category: 'Database',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify workshops.is_active: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { error } = await checkWithTimeout(() =>
      client.from('workshops').select('id, is_active').limit(1),
    );
    const missing = Boolean(
      error && /is_active/i.test(error.message || '') && /schema cache|does not exist|Could not find/i.test(error.message || ''),
    );
    if (missing) {
      return {
        name: 'Workshop listing toggle',
        category: 'Database',
        status: 'down',
        responseTime: Date.now() - start,
        message: 'workshops.is_active column missing',
        reason: 'Run database/379_workshops_is_active.sql in Supabase SQL Editor so Super Admin can hide closed workshops without deleting them.',
        quickFix: {
          label: 'Open Workshops',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/workshops' },
        },
        lastChecked: new Date().toISOString(),
        details: { error: error?.message },
      };
    }
    if (error) {
      return {
        name: 'Workshop listing toggle',
        category: 'Database',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: error.message,
        reason: error.message,
        lastChecked: new Date().toISOString(),
      };
    }
    return {
      name: 'Workshop listing toggle',
      category: 'Database',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: 'workshops.is_active ready',
      reason: 'Listing on/off column exists.',
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'Workshop listing toggle',
      category: 'Database',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Check failed',
      reason: e?.message || 'Check failed',
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkCompetitorIntel(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Competitor Intel',
      category: 'SEO',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify competitor tables: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const tableRes = await checkWithTimeout(() =>
      client.from('competitors').select('id', { count: 'exact', head: true }),
    );
    if (tableRes.error) {
      const missing = /does not exist|42P01/i.test(tableRes.error.message || '');
      return {
        name: 'Competitor Intel',
        category: 'SEO',
        status: missing ? 'down' : 'degraded',
        responseTime: Date.now() - start,
        message: missing ? 'competitors table missing' : tableRes.error.message,
        reason: missing
          ? 'Run database/371_competitor_intel.sql in Supabase SQL Editor, then open Advanced SEO → Competitors.'
          : tableRes.error.message,
        quickFix: {
          label: 'Open Competitors',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/competitors' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    let crononJob: { jobname?: string; schedule?: string; active?: boolean } | null = null;
    try {
      const cronRes = await client
        .schema('cron')
        .from('job')
        .select('jobname, schedule, active')
        .eq('jobname', 'competitor-seo-monitor')
        .maybeSingle();
      if (!cronRes.error && cronRes.data) crononJob = cronRes.data as any;
    } catch {
      crononJob = null;
    }

    const { data: lastRun } = await client
      .from('competitor_crawl_runs')
      .select('started_at, finished_at, status, pages_scanned, error')
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const lastAt = lastRun?.finished_at || lastRun?.started_at;
    const ageHours = lastAt ? (Date.now() - new Date(lastAt).getTime()) / 36e5 : Infinity;
    const failed = String(lastRun?.status || '') === 'failed';
    const crononMissing = !crononJob;
    const crononOff = crononJob?.active === false;
    const overdue = ageHours > 12;

    const status: ServiceStatus = failed || crononOff
      ? 'degraded'
      : crononMissing && overdue
        ? 'degraded'
        : overdue
          ? 'degraded'
          : 'healthy';

    return {
      name: 'Competitor Intel',
      category: 'SEO',
      status,
      responseTime: Date.now() - start,
      message: failed
        ? 'Last competitor crawl failed'
        : !lastRun
          ? 'Tables ready — no crawl yet'
          : overdue
            ? `Last crawl ${Math.round(ageHours)}h ago`
            : `Last crawl ${lastRun.pages_scanned || 0} pages`,
      reason: failed
        ? String(lastRun?.error || 'Last /api/cron/competitor-seo run failed.')
        : crononMissing
          ? 'Supabase Cronon has no competitor-seo-monitor job. Vercel cron is a backup. Run database/372_competitor_intel_pg_cron.sql.'
          : crononOff
            ? 'Cronon job competitor-seo-monitor is inactive.'
            : overdue
              ? 'No successful crawl in 12h. Use Advanced SEO → Competitors → Scan now, or wait for the 6-hour cron.'
              : 'Public-page competitor SEO monitor is current.',
      quickFix: {
        label: 'Open Competitors',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/competitors' },
      },
      lastChecked: new Date().toISOString(),
      details: {
        last_run_at: lastAt || null,
        last_status: lastRun?.status || null,
        cronon_job: crononJob?.jobname || null,
        cronon_active: crononJob?.active ?? null,
      },
    };
  } catch (e: any) {
    return {
      name: 'Competitor Intel',
      category: 'SEO',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Check failed',
      reason: String(e?.message || e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkSitemap(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Public Sitemap',
      category: 'SEO',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'Cannot check sitemap (DB unavailable)',
      reason: configError || 'No admin client',
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const [{ data: latestBlogs, error: blogError }, { count: pageCount, error: pageError }] = await Promise.all([
      client
        .from('blogs')
        .select('slug, seo_data')
        .eq('status', 'published')
        .order('published_at', { ascending: false })
        .limit(8),
      client.from('site_page_seo').select('id', { count: 'exact', head: true }).eq('active', true).eq('noindex', false),
    ]);

    if (blogError) throw blogError;
    if (pageError && !/does not exist|42P01/i.test(pageError.message)) throw pageError;

    const { listBlogSitemapEntries } = await import('@/lib/workshop-page-seo');
    const { isBlogIndexable } = await import('@/lib/blog/seo');
    const sitemapBlogs = await listBlogSitemapEntries();
    const sitemapSlugs = new Set(sitemapBlogs.map((row) => row.slug));
    const missing = (latestBlogs || [])
      .filter((row: any) => isBlogIndexable(row.seo_data))
      .filter((row: any) => !sitemapSlugs.has(String(row.slug)));

    if (missing.length) {
      return {
        name: 'Public Sitemap',
        category: 'SEO',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: `${missing.length} recent published blog(s) missing from sitemap`,
        reason: `Missing slugs: ${missing.map((row: any) => row.slug).slice(0, 4).join(', ')}`,
        lastChecked: new Date().toISOString(),
        quickFix: {
          label: 'Open Advanced SEO',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/site-seo' },
        },
        details: { sitemap_blogs: sitemapBlogs.length, managed_pages: pageCount || 0, missing: missing.map((row: any) => row.slug) },
      };
    }

    return {
      name: 'Public Sitemap',
      category: 'SEO',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: `${sitemapBlogs.length} blogs and ${pageCount || 0} pages included automatically`,
      reason: 'Published blogs and indexable pages are added to /sitemap.xml on publish.',
      lastChecked: new Date().toISOString(),
      quickFix: {
        label: 'View sitemap.xml',
        action: 'external-link',
        actionPayload: { url: 'https://myfng.in/sitemap.xml' },
      },
      details: { sitemap_blogs: sitemapBlogs.length, managed_pages: pageCount || 0 },
    };
  } catch (e: any) {
    return {
      name: 'Public Sitemap',
      category: 'SEO',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Sitemap check failed',
      reason: e?.message || String(e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkEmailService(): Promise<HealthCheck> {
  const start = Date.now();
  try {
    const { loadOtpChannelConfig, emailOtpReady } = await import('@/lib/otp/channelConfig');
    const otpEmail = await loadOtpChannelConfig();
    if (otpEmail.email) {
      const ready = emailOtpReady(otpEmail);
      return {
        name: 'Email (SMTP)',
        category: 'Notifications',
        status: ready ? 'healthy' : 'degraded',
        responseTime: Date.now() - start,
        message: ready ? `OTP mailbox ${otpEmail.email_from || otpEmail.email_user}` : 'Email OTP is on, but the mailbox is incomplete',
        reason: ready ? 'Booking and login can send a code from the saved mailbox.' : 'Host, username, password, and from address are required.',
        quickFix: { label: 'Open OTP settings', action: 'internal-link', actionPayload: { url: '/dashboard/super_admin/otp' } },
        lastChecked: new Date().toISOString(),
      };
    }
  } catch {
    // Fall through to the env check.
  }
  const sendgrid = Boolean(String(process.env.SENDGRID_API_KEY || '').trim());
  const smtpHost = process.env.SMTP_HOST || process.env.EMAIL_HOST;
  if (sendgrid || smtpHost) {
    return {
      name: 'Email (SMTP)',
      category: 'Notifications',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: sendgrid ? 'SendGrid key present' : `SMTP host: ${smtpHost}`,
      reason: 'Optional email path is configured. Customer comms still go via WhatsApp.',
      lastChecked: new Date().toISOString(),
    };
  }
  return {
    name: 'Email (SMTP)',
    category: 'Notifications',
    status: 'degraded',
    responseTime: Date.now() - start,
    message: 'Email optional — WhatsApp is primary',
    reason:
      'No SendGrid/SMTP env. Invoice/receipt email is stubbed. Not required for calls, recordings, or WhatsApp.',
    lastChecked: new Date().toISOString(),
  };
}

async function checkOpenAI(): Promise<HealthCheck> {
  const start = Date.now();
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return {
      name: 'OpenAI / AI Services',
      category: 'AI',
      status: 'down',
      responseTime: 0,
      message: 'API key missing',
      reason: 'OPENAI_API_KEY is not set in environment. AI features (chatbot, content generation) will not work.',
      quickFix: { label: 'Check Environment Variables', action: 'check-env', actionPayload: { vars: ['OPENAI_API_KEY'] } },
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const response = await checkWithTimeout(() =>
      fetch('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` },
      })
    );
    const responseTime = Date.now() - start;
    if (!response.ok) {
      return {
        name: 'OpenAI / AI Services',
        category: 'AI',
        status: 'down',
        responseTime,
        message: `API returned ${response.status}`,
        reason: response.status === 401 ? 'OpenAI API key is invalid or expired. Generate a new key from platform.openai.com.' :
          response.status === 429 ? 'Rate limited or quota exceeded. Check your OpenAI billing and usage limits.' :
          `OpenAI returned HTTP ${response.status}. Check https://status.openai.com`,
        quickFix: response.status === 401 ? { label: 'OpenAI API Keys', action: 'external-link', actionPayload: { url: 'https://platform.openai.com/api-keys' } } :
          response.status === 429 ? { label: 'Check OpenAI Usage', action: 'external-link', actionPayload: { url: 'https://platform.openai.com/usage' } } : null,
        lastChecked: new Date().toISOString(),
      };
    }
    return {
      name: 'OpenAI / AI Services',
      category: 'AI',
      status: responseTime > 5000 ? 'degraded' : 'healthy',
      responseTime,
      message: 'AI service operational',
      reason: 'OpenAI API is responding. All AI features are functional.',
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'OpenAI / AI Services',
      category: 'AI',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'AI service unreachable',
      reason: `Cannot reach OpenAI: ${e.message}. Check https://status.openai.com`,
      quickFix: { label: 'Check OpenAI Status', action: 'external-link', actionPayload: { url: 'https://status.openai.com' } },
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkMisaAiMonitoring(): Promise<HealthCheck> {
  const start = Date.now();
  const openAiApiKey = Boolean(process.env.OPENAI_API_KEY?.trim());
  const openAiAdminKey = Boolean(
    process.env.OPENAI_ADMIN_API_KEY?.trim() || process.env.OPENAI_ADMIN_KEY?.trim(),
  );
  const misaModel = process.env.OPENAI_MODEL || 'gpt-4o';

  if (!openAiApiKey) {
    return {
      name: 'MISA AI Monitoring',
      category: 'AI',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'OPENAI_API_KEY missing',
      reason: 'MISA chat, booking AI, and WhatsApp brain need OPENAI_API_KEY. Billing dashboard also needs OPENAI_ADMIN_API_KEY.',
      quickFix: {
        label: 'Open MISA Dashboard',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/misa-ai' },
      },
      lastChecked: new Date().toISOString(),
      details: { openai_api_key: false, openai_admin_key: openAiAdminKey, model: misaModel },
    };
  }

  const { client } = getAdminClient();
  let usageTableReady = false;
  let usageLogs7d = 0;
  let trackedSpend7dUsd = 0;

  if (client) {
    const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const { data: usageRows, error } = await client
      .from('misa_ai_usage_logs')
      .select('estimated_cost_usd')
      .gte('created_at', since7d)
      .limit(5000);

    if (!error) {
      usageTableReady = true;
      usageLogs7d = (usageRows || []).length;
      trackedSpend7dUsd = (usageRows || []).reduce(
        (sum, row) => sum + Number((row as { estimated_cost_usd?: number }).estimated_cost_usd || 0),
        0,
      );
    }
  }

  let adminBillingOk: boolean | null = null;
  let adminBillingError: string | undefined;
  if (openAiAdminKey) {
    const probe = await probeOpenAiAdminBillingAccess();
    adminBillingOk = probe.ok;
    adminBillingError = probe.error;
  }

  const usdInr = getMisaAiUsdInrRate();
  let status: ServiceStatus = 'healthy';
  let message = 'MISA AI stack ready';
  let reason = `Model ${misaModel}. Chat API key OK.`;

  if (!openAiAdminKey) {
    status = 'degraded';
    message = 'Live OpenAI billing not configured';
    reason =
      'OPENAI_ADMIN_API_KEY missing — MISA Dashboard cannot show realtime org usage/billing from platform.openai.com. Add Admin key from OpenAI → Settings → Admin keys.';
  } else if (adminBillingOk === false) {
    status = 'degraded';
    message = 'Admin billing API failed';
    reason = adminBillingError || 'OPENAI_ADMIN_API_KEY is set but OpenAI org costs API rejected the request.';
  } else if (!usageTableReady) {
    status = 'degraded';
    message = 'Usage logs table missing';
    reason =
      'Run database/278_misa_ai_usage_logs.sql on Supabase to enable per-request MISA token/cost logs in admin dashboard.';
  } else {
    const spendNote =
      trackedSpend7dUsd > 0
        ? ` Internal logs (7d): $${trackedSpend7dUsd.toFixed(2)} (≈₹${Math.round(trackedSpend7dUsd * usdInr)}), ${usageLogs7d} requests.`
        : usageLogs7d > 0
          ? ` ${usageLogs7d} MISA requests logged in last 7 days.`
          : ' No MISA usage logs yet — chat activity will populate after migration + new chats.';
    reason += spendNote;
    if (adminBillingOk) {
      reason += ' Live OpenAI org billing API connected.';
    }
  }

  let balanceStatus: Awaited<ReturnType<typeof getOpenAiCreditBalanceStatus>> | null = null;
  try {
    balanceStatus = await getOpenAiCreditBalanceStatus();
    if (balanceStatus.configured && balanceStatus.is_low) {
      status = 'degraded';
      message = 'OpenAI prepaid balance low';
      const pending = balanceStatus.pending_milestones_usd || [];
      reason =
        `Estimated remaining credit $${(balanceStatus.estimated_remaining_usd ?? 0).toFixed(2)}. ` +
        (pending.length > 0
          ? `Pending milestone alerts: $${pending.join(', $')}.`
          : `Milestones already alerted ($${balanceStatus.settings.alert_milestones_sent.join(', $') || 'none'}).`) +
        ' Top up and update baseline in MISA AI dashboard.';
    } else if (balanceStatus.configured && balanceStatus.estimated_remaining_usd !== null) {
      reason += ` Estimated OpenAI credit left: $${balanceStatus.estimated_remaining_usd.toFixed(2)}.`;
    } else if (!balanceStatus.configured && openAiAdminKey) {
      reason += ' Set OpenAI credit baseline in MISA AI dashboard for low-balance WhatsApp alerts.';
    }
  } catch {
    // non-blocking
  }

  return {
    name: 'MISA AI Monitoring',
    category: 'AI',
    status,
    responseTime: Date.now() - start,
    message,
    reason,
    quickFix: {
      label: 'Open MISA Dashboard',
      action: 'internal-link',
      actionPayload: { url: '/dashboard/super_admin/misa-ai' },
    },
    lastChecked: new Date().toISOString(),
    details: {
      openai_api_key: openAiApiKey,
      openai_admin_key: openAiAdminKey,
      admin_billing_api: adminBillingOk,
      usage_logs_table: usageTableReady,
      usage_logs_7d: usageLogs7d,
      tracked_spend_7d_usd: Number(trackedSpend7dUsd.toFixed(4)),
      tracked_spend_7d_inr: Math.round(trackedSpend7dUsd * usdInr),
      model: misaModel,
      dashboard_path: '/dashboard/super_admin/misa-ai',
      openai_estimated_remaining_usd: balanceStatus?.estimated_remaining_usd ?? null,
      openai_balance_low: balanceStatus?.is_low ?? false,
      openai_balance_alert_enabled: balanceStatus?.settings.alert_enabled ?? false,
    },
  };
}

async function checkGoogleMaps(): Promise<HealthCheck> {
  const start = Date.now();
  const apiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    return {
      name: 'Google Maps',
      category: 'Third Party',
      status: 'down',
      responseTime: 0,
      message: 'API key missing',
      reason: 'GOOGLE_MAPS_API_KEY / NEXT_PUBLIC_GOOGLE_MAPS_API_KEY not set. Maps and geocoding features won\'t work.',
      quickFix: { label: 'Check Environment Variables', action: 'check-env', actionPayload: { vars: ['GOOGLE_MAPS_API_KEY', 'NEXT_PUBLIC_GOOGLE_MAPS_API_KEY'] } },
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const response = await checkWithTimeout(() =>
      fetch('https://maps.googleapis.com', { method: 'HEAD' })
    );
    const responseTime = Date.now() - start;
    return {
      name: 'Google Maps',
      category: 'Third Party',
      status: responseTime > 5000 ? 'degraded' : 'healthy',
      responseTime,
      message: 'Maps API key configured & servers reachable',
      reason: 'Google Maps API key is set and Google servers are responding. Maps will work correctly in the browser.',
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'Google Maps',
      category: 'Third Party',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Google Maps unreachable',
      reason: `Cannot reach Google Maps servers: ${e.message}. Check internet connectivity.`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkCronJobs(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();

  if (!client) {
    return {
      name: 'Scheduled Jobs (Cron)',
      category: 'Background Jobs',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: 'Cannot check (DB unavailable)',
      reason: `Cron check skipped because database admin client is not available: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { data, error } = await client
      .from('cron_job_logs')
      .select('id, job_name, status, executed_at')
      .order('executed_at', { ascending: false })
      .limit(5);
    const responseTime = Date.now() - start;

    if (error) {
      return {
        name: 'Scheduled Jobs (Cron)',
        category: 'Background Jobs',
        status: 'healthy',
        responseTime,
        message: 'No cron log table found',
        reason: 'Table "cron_job_logs" does not exist. This is OK if cron logging is not configured yet.',
        lastChecked: new Date().toISOString(),
      };
    }

    const failedJobs = (data || []).filter((j: any) => j.status === 'failed');
    return {
      name: 'Scheduled Jobs (Cron)',
      category: 'Background Jobs',
      status: failedJobs.length > 2 ? 'degraded' : 'healthy',
      responseTime,
      message: failedJobs.length > 0 ? `${failedJobs.length} recent failures` : 'All jobs running normally',
      reason: failedJobs.length > 0 ? `${failedJobs.length} of last 5 cron jobs failed. Check job logs for details.` : 'All recent scheduled jobs completed successfully.',
      lastChecked: new Date().toISOString(),
      details: { recentJobs: data?.length || 0, failedJobs: failedJobs.length },
    };
  } catch (e: any) {
    return {
      name: 'Scheduled Jobs (Cron)',
      category: 'Background Jobs',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: 'Cron monitoring not configured',
      reason: 'Could not check cron status. This feature is optional.',
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkSSL(): Promise<HealthCheck> {
  const start = Date.now();
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXTAUTH_URL || '';
  if (!siteUrl) {
    return {
      name: 'SSL Certificate',
      category: 'Security',
      status: 'healthy',
      responseTime: 0,
      message: 'Site URL not configured',
      reason: 'NEXT_PUBLIC_SITE_URL not set, so SSL verification is skipped. Set it for automated SSL monitoring.',
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const response = await checkWithTimeout(() => fetch(siteUrl, { method: 'HEAD' }));
    const responseTime = Date.now() - start;
    return {
      name: 'SSL Certificate',
      category: 'Security',
      status: 'healthy',
      responseTime,
      message: 'SSL certificate valid',
      reason: `Site ${siteUrl} is reachable via HTTPS. SSL is working.`,
      lastChecked: new Date().toISOString(),
      details: { siteUrl },
    };
  } catch (e: any) {
    return {
      name: 'SSL Certificate',
      category: 'Security',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e.message || 'SSL check failed',
      reason: e.message?.includes('certificate') ? `SSL certificate issue: ${e.message}. Certificate may be expired or misconfigured.` :
        `Could not reach ${siteUrl}: ${e.message}`,
      quickFix: e.message?.includes('certificate') ? { label: 'Check SSL Certificate', action: 'external-link', actionPayload: { url: `https://www.ssllabs.com/ssltest/analyze.html?d=${new URL(siteUrl).hostname}` } } : null,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkBookingWonSheet(): Promise<HealthCheck> {
  const start = Date.now();
  try {
    const { bookingWonSheetReadable } = await import('@/lib/telecaller/bookingWonSheet');
    const result = await checkWithTimeout(() => bookingWonSheetReadable(), 8000);
    const responseTime = Date.now() - start;
    if (result.ok) {
      return {
        name: 'Booking confirmed sheet',
        category: 'Third Party',
        status: 'healthy',
        responseTime,
        message: 'Today tab is writable',
        reason: 'Booking confirmed leads can be appended to the DAILY Telecrm Won Records sheet.',
        lastChecked: new Date().toISOString(),
      };
    }
    return {
      name: 'Booking confirmed sheet',
      category: 'Third Party',
      status: 'degraded',
      responseTime,
      message: 'Sheet not writable',
      reason: result.error || 'Could not read the booking sheet. Share it with the MyFNG service account as Editor.',
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'Booking confirmed sheet',
      category: 'Third Party',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Sheet check failed',
      reason: e?.message || 'Could not reach Google Sheets.',
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkSARVTelephony(): Promise<HealthCheck> {
  const start = Date.now();
  const deepcallUserId = process.env.DEEPCALL_USER_ID || '11965974';
  const apiBase = process.env.DEEPCALL_API_BASE || 'https://v4-api.deepcall.com';

  try {
    const response = await checkWithTimeout(() =>
      fetch(apiBase, { method: 'HEAD' })
    );
    const responseTime = Date.now() - start;
    return {
      name: 'SARV / Deepcall Telephony',
      category: 'Third Party',
      status: responseTime > 5000 ? 'degraded' : 'healthy',
      responseTime,
      message: 'Deepcall API reachable',
      reason: 'SARV/Deepcall telephony service is configured and server is reachable.',
      lastChecked: new Date().toISOString(),
      details: { userId: deepcallUserId, apiBase },
    };
  } catch (e: any) {
    return {
      name: 'SARV / Deepcall Telephony',
      category: 'Third Party',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'Deepcall API unreachable',
      reason: `Cannot reach Deepcall server at ${apiBase}: ${e.message}. Telecaller dialer may not work.`,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkSmartfloClickToCall(): Promise<HealthCheck> {
  const start = Date.now();
  const cfg = await getClickToCallConfig();
  const gateway = cfg.gateway_url;
  const did = cfg.did;
  const provider = cfg.provider;

  if (!cfg.enabled) {
    return {
      name: 'Smartflo Click-to-Call',
      category: 'Third Party',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Click-to-call disabled in admin settings',
      reason: 'Enable under Super Admin → Click to Call.',
      lastChecked: new Date().toISOString(),
      quickFix: {
        label: 'Open Click to Call setup',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/click-to-call' },
      },
      details: { enabled: false, gateway, did, provider },
    };
  }

  try {
    // Probe host only — do not initiate a real call
    const u = new URL(gateway);
    const probe = await checkWithTimeout(() =>
      fetch(`${u.origin}/functions/v1`, { method: 'GET' }).catch(() =>
        fetch(u.origin, { method: 'HEAD' }),
      ),
    );
    const responseTime = Date.now() - start;
    const ok = Boolean(probe);
    return {
      name: 'Smartflo Click-to-Call',
      category: 'Third Party',
      status: ok ? (responseTime > 5000 ? 'degraded' : 'healthy') : 'degraded',
      responseTime,
      message: ok ? 'Click-to-call gateway host reachable' : 'Gateway probe inconclusive',
      reason: `Hits gateway URL with ?from=&to=&did=. Assigned DIDs are exclusive. Fresh auto-dial respects IST calling hours (${cfg.auto_dial_start || '10:00'}–${cfg.auto_dial_end || '19:00'}); off-hours catch-up via /api/cron/auto-dial-fresh-hours.`,
      lastChecked: new Date().toISOString(),
      quickFix: {
        label: 'Open Click to Call setup',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/click-to-call' },
      },
      details: {
        gateway,
        did,
        provider,
        enabled: true,
        exclusive_did_assignments: (cfg.did_assignments || []).filter((a) => a.telecaller_id)
          .length,
        unassigned_dids: (cfg.did_assignments || []).filter((a) => a.did && !a.telecaller_id)
          .length,
        auto_dial_on_fresh_assign: Boolean(cfg.auto_dial_on_fresh_assign),
        auto_dial_hours_enabled: Boolean(cfg.auto_dial_hours_enabled),
        auto_dial_window: `${cfg.auto_dial_start || '10:00'}–${cfg.auto_dial_end || '19:00'} IST`,
        auto_dial_days: cfg.auto_dial_days,
        auto_dial_open_now: evaluateAutoDialWindow(cfg, null).allowed,
        catchup_cron: '/api/cron/auto-dial-fresh-hours',
        has_gateway_key: Boolean(cfg.gateway_key),
        has_smartflo_api_token: Boolean(cfg.smartflo_api_token),
        env: {
          CLICK_TO_CALL_GATEWAY_URL: Boolean(process.env.CLICK_TO_CALL_GATEWAY_URL),
          CLICK_TO_CALL_DID: Boolean(process.env.CLICK_TO_CALL_DID),
          CLICK_TO_CALL_PROVIDER: Boolean(process.env.CLICK_TO_CALL_PROVIDER),
          CLICK_TO_CALL_GATEWAY_KEY: Boolean(
            process.env.CLICK_TO_CALL_GATEWAY_KEY || process.env.CLICK_TO_CALL_ANON_KEY,
          ),
          SMARTFLO_API_TOKEN: Boolean(process.env.SMARTFLO_API_TOKEN),
        },
      },
    };
  } catch (e: any) {
    return {
      name: 'Smartflo Click-to-Call',
      category: 'Third Party',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Click-to-call gateway unreachable',
      reason: `${e.message}. Check gateway URL on Click to Call setup.`,
      lastChecked: new Date().toISOString(),
      quickFix: {
        label: 'Open Click to Call setup',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/click-to-call' },
      },
      details: { gateway, did, provider },
    };
  }
}

async function checkSmartfloRecordings(): Promise<HealthCheck> {
  const start = Date.now();
  const cfg = await getClickToCallConfig();
  const hasToken = Boolean(cfg.smartflo_api_token || process.env.SMARTFLO_API_TOKEN);

  if (!hasToken) {
    return {
      name: 'Smartflo Call Recordings',
      category: 'Third Party',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Smartflo API token (c2c) missing',
      reason:
        'Save the c2c token under Super Admin → Click to Call to pull CDR recording_url into CRM.',
      lastChecked: new Date().toISOString(),
      quickFix: {
        label: 'Open Click to Call setup',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/click-to-call' },
      },
      details: {
        has_token: false,
        cron: '/api/cron/smartflo-recordings',
        webhook: '/api/webhooks/smartflo',
      },
    };
  }

  try {
    const { supabaseAdmin } = getSupabaseAdmin();
    if (!supabaseAdmin) {
      return {
        name: 'Smartflo Call Recordings',
        category: 'Third Party',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Admin DB client unavailable',
        reason: 'Cannot verify smartflo_call_recordings table.',
        lastChecked: new Date().toISOString(),
      };
    }

    const { error: tableErr } = await supabaseAdmin
      .from('smartflo_call_recordings')
      .select('id', { count: 'exact', head: true })
      .limit(1);

    if (tableErr) {
      const missing =
        /does not exist|schema cache|relation/i.test(tableErr.message || '') ||
        tableErr.code === '42P01' ||
        tableErr.code === 'PGRST205';
      return {
        name: 'Smartflo Call Recordings',
        category: 'Third Party',
        status: missing ? 'degraded' : 'healthy',
        responseTime: Date.now() - start,
        message: missing
          ? 'Migration pending: smartflo_call_recordings'
          : 'Token saved; table probe inconclusive',
        reason: missing
          ? 'Run database/337_smartflo_call_recordings.sql on Supabase, then Sync recordings.'
          : tableErr.message,
        lastChecked: new Date().toISOString(),
        quickFix: {
          label: 'Open Click to Call setup',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/click-to-call' },
        },
        details: { table_error: tableErr.message, has_token: true },
      };
    }

    const since = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const { count: withRec } = await supabaseAdmin
      .from('smartflo_call_recordings')
      .select('id', { count: 'exact', head: true })
      .not('recording_url', 'is', null)
      .gte('created_at', since);

    let cronEnabled = true;
    let cronInterval = 15;
    let lastRunAt: string | null = null;
    let lastRunOk: boolean | null = null;
    let lastRunSummary: string | null = null;
    let lastTickAt: string | null = null;
    try {
      const { getSmartfloRecordingsCronSettings } = await import(
        '@/lib/telecaller/smartfloRecordingsCronSettings'
      );
      const cron = await getSmartfloRecordingsCronSettings();
      cronEnabled = cron.enabled;
      cronInterval = cron.interval_minutes;
      lastRunAt = cron.last_run_at;
      lastRunOk = cron.last_run_ok;
      lastRunSummary = cron.last_run_summary;
      lastTickAt = cron.last_tick_at;
    } catch {
      /* ignore */
    }

    const lastRunMs = lastRunAt ? Date.parse(lastRunAt) : NaN;
    const lastTickMs = lastTickAt ? Date.parse(lastTickAt) : NaN;
    const lastActivityMs = Math.max(
      Number.isFinite(lastRunMs) ? lastRunMs : 0,
      Number.isFinite(lastTickMs) ? lastTickMs : 0,
    );
    const staleMs = Math.max(cronInterval * 2, 30) * 60 * 1000;
    const cronOverdue = cronEnabled && (!lastActivityMs || Date.now() - lastActivityMs > staleMs);

    let status: HealthCheck['status'] = 'healthy';
    let message = `CDR sync ready · every ${cronInterval}m`;
    let reason = `${withRec || 0} recording URL(s) ingested in last 48h. Cron /api/cron/smartflo-recordings every ${cronInterval}m (admin); webhook /api/webhooks/smartflo optional.`;
    if (!cronEnabled) {
      status = 'degraded';
      message = 'CDR cron is OFF in admin';
      reason = 'Enable Smartflo recordings cron on WhatsApp Cron Jobs page to resume auto-sync.';
    } else if (cronOverdue) {
      status = 'down';
      message = lastRunAt
        ? 'CDR cron overdue — last run stale'
        : 'CDR cron has never completed';
      reason = lastRunAt
        ? `Last run ${lastRunAt}${lastRunSummary ? ` · ${lastRunSummary}` : ''}. Vercel tick should hit /api/cron/smartflo-recordings every 5 min.`
        : 'No last_run_at in system_settings. Cron likely 401 (auth) or timing out before it can save status. Use Recordings → Sync now.';
    }

    return {
      name: 'Smartflo Call Recordings',
      category: 'Third Party',
      status,
      responseTime: Date.now() - start,
      message,
      reason,
      lastChecked: new Date().toISOString(),
      quickFix: {
        label: cronOverdue ? 'Open recordings page' : 'Open recordings cron controls',
        action: 'internal-link',
        actionPayload: {
          url: cronOverdue
            ? '/dashboard/super_admin/recordings'
            : '/dashboard/super_admin/whatsapp-cron',
        },
      },
      details: {
        has_token: true,
        recordings_48h: withRec || 0,
        cron_enabled: cronEnabled,
        cron_interval_minutes: cronInterval,
        cron_overdue: cronOverdue,
        last_run_at: lastRunAt,
        last_run_ok: lastRunOk,
        last_run_summary: lastRunSummary,
        last_tick_at: lastTickAt,
        cron: '/api/cron/smartflo-recordings',
        webhook: '/api/webhooks/smartflo',
        SMARTFLO_WEBHOOK_SECRET: Boolean(process.env.SMARTFLO_WEBHOOK_SECRET),
      },
    };
  } catch (e: any) {
    return {
      name: 'Smartflo Call Recordings',
      category: 'Third Party',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Recordings check failed',
      reason: e?.message || String(e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkSmartfloDialSessions(): Promise<HealthCheck> {
  const start = Date.now();
  try {
    const { supabaseAdmin } = getSupabaseAdmin();
    if (!supabaseAdmin) {
      return {
        name: 'Smartflo Live Dial UI',
        category: 'Third Party',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Admin DB client unavailable',
        reason: 'Cannot verify smartflo_dial_sessions.',
        lastChecked: new Date().toISOString(),
      };
    }

    const { error } = await supabaseAdmin
      .from('smartflo_dial_sessions')
      .select('id', { count: 'exact', head: true })
      .limit(1);

    if (error) {
      const missing =
        /does not exist|schema cache|relation/i.test(error.message || '') ||
        error.code === '42P01' ||
        error.code === 'PGRST205';
      return {
        name: 'Smartflo Live Dial UI',
        category: 'Third Party',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: missing
          ? 'Migration pending: smartflo_dial_sessions'
          : 'Dial sessions probe inconclusive',
        reason: missing
          ? 'Run database/338_smartflo_dial_sessions.sql. Dialer waits for Smartflo answer webhook before showing duration.'
          : error.message,
        lastChecked: new Date().toISOString(),
        quickFix: {
          label: 'Open Click to Call setup',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/click-to-call' },
        },
        details: {
          migration: 'database/338_smartflo_dial_sessions.sql',
          webhook: '/api/webhooks/smartflo',
          trigger: 'Call answered by Customer (Click to call)',
        },
      };
    }

    return {
      name: 'Smartflo Live Dial UI',
      category: 'Third Party',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: 'Dial sessions table ready',
      reason:
        'Live duration only after Smartflo webhook “Call answered by Customer (Click to call)” → /api/webhooks/smartflo.',
      lastChecked: new Date().toISOString(),
      details: {
        table: 'smartflo_dial_sessions',
        webhook: '/api/webhooks/smartflo',
        poll: '/api/telecaller/crm/dial-session',
      },
    };
  } catch (e: any) {
    return {
      name: 'Smartflo Live Dial UI',
      category: 'Third Party',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Dial sessions check failed',
      reason: e?.message || String(e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkCallIntelligence(): Promise<HealthCheck> {
  const start = Date.now();
  try {
    const { supabaseAdmin } = getSupabaseAdmin();
    if (!supabaseAdmin) {
      return {
        name: 'Call Intelligence',
        category: 'Database',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Admin DB client unavailable',
        reason: 'Cannot verify telecaller_call_analyses.',
        lastChecked: new Date().toISOString(),
      };
    }

    const { count, error } = await supabaseAdmin
      .from('telecaller_call_analyses')
      .select('id', { count: 'exact', head: true })
      .limit(1);

    const playbookProbe = await supabaseAdmin
      .from('ai_sales_playbook')
      .select('id', { count: 'exact', head: true })
      .limit(1);
    const leadIqProbe = await supabaseAdmin
      .from('telecaller_lead_iq')
      .select('id', { count: 'exact', head: true })
      .limit(1);
    const agentsProbe = await supabaseAdmin
      .from('call_iq_agents')
      .select('id', { count: 'exact', head: true })
      .limit(1);

    if (error) {
      const missing =
        /does not exist|schema cache|relation/i.test(error.message || '') ||
        error.code === '42P01' ||
        error.code === 'PGRST205';
      return {
        name: 'Call Intelligence',
        category: 'Database',
        status: missing ? 'degraded' : 'healthy',
        responseTime: Date.now() - start,
        message: missing
          ? 'Migration pending: telecaller_call_analyses'
          : 'Analyses table probe inconclusive',
        reason: missing
          ? 'Run database/339_telecaller_call_analyses.sql so free quality/sentiment scores persist.'
          : error.message,
        lastChecked: new Date().toISOString(),
        quickFix: {
          label: 'Open Call Intelligence',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/call-intelligence' },
        },
        details: {
          migration: 'database/339_telecaller_call_analyses.sql',
          engine: 'free_heuristics_v1',
          paid_ai: false,
        },
      };
    }

    const playbookMissing =
      playbookProbe.error &&
      (/does not exist|schema cache|relation/i.test(playbookProbe.error.message || '') ||
        playbookProbe.error.code === '42P01' ||
        playbookProbe.error.code === 'PGRST205');
    const leadIqMissing =
      leadIqProbe.error &&
      (/does not exist|schema cache|relation/i.test(leadIqProbe.error.message || '') ||
        leadIqProbe.error.code === '42P01' ||
        leadIqProbe.error.code === 'PGRST205');

    if (playbookMissing || leadIqMissing) {
      return {
        name: 'Call Intelligence',
        category: 'Database',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'AI Suite migration pending',
        reason: 'Run database/348_ai_suite_call_lead_iq.sql for Sales Playbook, SOP audit, and Lead IQ.',
        lastChecked: new Date().toISOString(),
        quickFix: {
          label: 'Open AI Suite',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/ai-suite' },
        },
        details: {
          migration: 'database/348_ai_suite_call_lead_iq.sql',
          playbook: playbookMissing ? 'missing' : 'ok',
          lead_iq: leadIqMissing ? 'missing' : 'ok',
        },
      };
    }

    return {
      name: 'Call Intelligence',
      category: 'Database',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: 'Call IQ + Lead IQ tables ready',
      reason: `${typeof count === 'number' ? count : 0} call analyses. Connected recordings auto-run Deep AI SOP (cron + recording attach). Red flags persist on sop_audit.`,
      lastChecked: new Date().toISOString(),
      quickFix: {
        label: 'Open AI Suite',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/ai-suite' },
      },
      details: {
        table: 'telecaller_call_analyses',
        playbook_table: 'ai_sales_playbook',
        lead_iq_table: 'telecaller_lead_iq',
        page: '/dashboard/super_admin/ai-suite',
        agents_migration: 'database/351_call_iq_agents.sql',
        call_iq_agents:
          agentsProbe.error &&
          (/does not exist|schema cache|relation/i.test(agentsProbe.error.message || '') ||
            agentsProbe.error.code === '42P01' ||
            agentsProbe.error.code === 'PGRST205')
            ? 'missing'
            : 'ok',
      },
    };
  } catch (e: any) {
    return {
      name: 'Call Intelligence',
      category: 'Database',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Call Intelligence check failed',
      reason: e?.message || String(e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkCrmMlDl(): Promise<HealthCheck> {
  const start = Date.now();
  try {
    const { supabaseAdmin } = getSupabaseAdmin();
    if (!supabaseAdmin) {
      return {
        name: 'CRM ML + DL',
        category: 'AI',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Admin DB client unavailable',
        reason: 'Cannot verify telecaller_lead_scores / telecaller_call_dl.',
        lastChecked: new Date().toISOString(),
      };
    }

    const scoresProbe = await supabaseAdmin
      .from('telecaller_lead_scores')
      .select('lead_id', { count: 'exact', head: true })
      .limit(1);
    const dlProbe = await supabaseAdmin
      .from('telecaller_call_dl')
      .select('call_log_id', { count: 'exact', head: true })
      .limit(1);
    const embedProbe = await supabaseAdmin
      .from('telecaller_lead_embeddings')
      .select('lead_id', { count: 'exact', head: true })
      .limit(1);

    const missingRel = (err: { message?: string; code?: string } | null) =>
      Boolean(
        err &&
          (/does not exist|schema cache|relation/i.test(err.message || '') ||
            err.code === '42P01' ||
            err.code === 'PGRST205'),
      );

    if (missingRel(scoresProbe.error) || missingRel(dlProbe.error) || missingRel(embedProbe.error)) {
      return {
        name: 'CRM ML + DL',
        category: 'AI',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Migration pending: CRM ML + DL tables',
        reason: 'Run database/354_crm_ml_dl_insights.sql so lead scores, voice transcripts, and similar-lead embeddings persist.',
        lastChecked: new Date().toISOString(),
        quickFix: {
          label: 'Open telecaller leads',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/telecaller/leads' },
        },
        details: {
          migration: 'database/354_crm_ml_dl_insights.sql',
          scores: missingRel(scoresProbe.error) ? 'missing' : 'ok',
          call_dl: missingRel(dlProbe.error) ? 'missing' : 'ok',
          embeddings: missingRel(embedProbe.error) ? 'missing' : 'ok',
        },
      };
    }

    const openAiReady = Boolean(process.env.OPENAI_API_KEY?.trim());
    const autoOn = String(process.env.CRM_DL_AUTO_TRANSCRIBE || '1').trim() !== '0';
    const since = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const recents = await supabaseAdmin
      .from('telecaller_call_logs')
      .select('id', { count: 'exact', head: true })
      .not('call_recording_url', 'is', null)
      .gte('call_duration', 20)
      .not('lead_id', 'is', null)
      .gte('created_at', since);

    const dlRecent = await supabaseAdmin
      .from('telecaller_call_dl')
      .select('call_log_id', { count: 'exact', head: true })
      .gte('processed_at', since)
      .not('transcript', 'is', null);

    const recordings48h = typeof recents.count === 'number' ? recents.count : 0;
    const transcribed48h = typeof dlRecent.count === 'number' ? dlRecent.count : 0;
    const overdue = Math.max(0, recordings48h - transcribed48h);

    let status: 'healthy' | 'degraded' | 'down' = 'healthy';
    let message = 'ML scores + DL voice pipeline ready';
    let reason = `${typeof scoresProbe.count === 'number' ? scoresProbe.count : 0} lead scores. Cron /api/cron/crm-ml-dl every 10m.`;
    if (!openAiReady) {
      status = 'degraded';
      message = 'ML scores work; DL voice needs OpenAI';
      reason = 'OPENAI_API_KEY missing — conversion score still runs, Whisper/emotion/similar leads will not.';
    } else if (autoOn && overdue >= 12) {
      status = 'degraded';
      message = 'DL transcripts falling behind';
      reason = `${overdue} recordings (last 48h, ≥20s) without a stored transcript. Check cron /api/cron/crm-ml-dl and OpenAI quota.`;
    }

    return {
      name: 'CRM ML + DL',
      category: 'AI',
      status,
      responseTime: Date.now() - start,
      message,
      reason,
      lastChecked: new Date().toISOString(),
      quickFix: {
        label: 'Open telecaller leads',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/telecaller/leads' },
      },
      details: {
        migration: 'database/354_crm_ml_dl_insights.sql',
        cron: '/api/cron/crm-ml-dl',
        openai: openAiReady,
        auto_transcribe: autoOn,
        scores: scoresProbe.count ?? 0,
        transcripts_48h: transcribed48h,
        recordings_48h: recordings48h,
      },
    };
  } catch (e: any) {
    return {
      name: 'CRM ML + DL',
      category: 'AI',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'CRM ML + DL check failed',
      reason: e?.message || String(e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function countActiveInstances(
  client: any,
  agentType: string,
): Promise<number | null> {
  const { count, error } = await client
    .from('whatsapp_agent_instances')
    .select('id', { count: 'exact', head: true })
    .eq('agent_type', agentType)
    .in('status', ['ACTIVE', 'WAITING']);

  if (error) return null;
  return count ?? 0;
}

async function checkWhatsAppAgents(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();

  if (!client) {
    return {
      name: 'WhatsApp AI Agents',
      category: 'AI',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'Cannot check (DB unavailable)',
      reason: `WhatsApp agent tables could not be queried: ${configError}`,
      quickFix: { label: 'Open Bot Flow', action: 'external-link', actionPayload: { url: '/dashboard/super_admin/bot-flow' } },
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { data: configs, error: cfgError } = await checkWithTimeout(() =>
      client.from('whatsapp_agent_configs').select('agent_type, enabled, model'),
    );
    const responseTime = Date.now() - start;

    if (cfgError) {
      const migrationMissing = cfgError.code === '42P01' || cfgError.message?.includes('does not exist');
      return {
        name: 'WhatsApp AI Agents',
        category: 'AI',
        status: 'down',
        responseTime,
        message: migrationMissing ? 'Migration not applied' : 'Config query failed',
        reason: migrationMissing
          ? 'Tables whatsapp_agent_configs/instances not found. Run database/260_whatsapp_agents.sql (and 267 for phase 4 indexes).'
          : `Agent config query failed: ${cfgError.message}`,
        quickFix: migrationMissing
          ? { label: 'Open Bot Flow', action: 'external-link', actionPayload: { url: '/dashboard/super_admin/bot-flow' } }
          : null,
        lastChecked: new Date().toISOString(),
        details: { errorCode: cfgError.code },
      };
    }

    const rows = (configs || []) as Array<{ agent_type: string; enabled: boolean; model?: string }>;
    const enabledAgents = rows.filter((r) => r.enabled).map((r) => r.agent_type);
    const [bookingActive, followupActive, chaseActive] = await Promise.all([
      countActiveInstances(client, 'BOOKING'),
      countActiveInstances(client, 'FOLLOWUP'),
      countActiveInstances(client, 'CHASE'),
    ]);

    const { count: pendingWakeups } = await client
      .from('whatsapp_agent_scheduled_wakeups')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'PENDING');

    const { count: stuckWakeups } = await client
      .from('whatsapp_agent_scheduled_wakeups')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'PROCESSING');

    const openAiReady = Boolean(process.env.OPENAI_API_KEY);
    const whatsappReady = Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);

    let status: ServiceStatus = 'healthy';
    let message = `${enabledAgents.length} agent(s) enabled`;
    let reason = 'MISA AI, Follow-up Bot, and Chase Bot configs are readable. Pause/Escalate, CRM_UPDATE poll, and instance dashboards are deployed in Bot Flow.';

    if (enabledAgents.length > 0 && (!openAiReady || !whatsappReady)) {
      status = 'degraded';
      const missing = [];
      if (!openAiReady) missing.push('OPENAI_API_KEY');
      if (!whatsappReady) missing.push('WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID');
      message = `Agents enabled but missing: ${missing.join(', ')}`;
      reason = 'One or more WhatsApp agents are enabled in Bot Flow but required env vars are missing, so live sends may fail.';
    } else if ((stuckWakeups ?? 0) > 0) {
      status = 'degraded';
      message = `${stuckWakeups} wakeup(s) stuck in PROCESSING`;
      reason = 'Scheduled agent wakeups are stuck. Cron recoverStuckWakeups should clear them on next /api/cron/whatsapp-agents run.';
    } else if (enabledAgents.length === 0) {
      message = 'All agents disabled (Bot Flow)';
      reason = 'WhatsApp agent tables are OK. Enable MISA AI / Follow-up / Chase from Bot Flow when ready.';
    }

    return {
      name: 'WhatsApp AI Agents',
      category: 'AI',
      status,
      responseTime,
      message,
      reason,
      quickFix: { label: 'Open Bot Flow', action: 'external-link', actionPayload: { url: '/dashboard/super_admin/bot-flow' } },
      lastChecked: new Date().toISOString(),
      details: {
        enabled_agents: enabledAgents,
        active_instances: {
          BOOKING: bookingActive,
          FOLLOWUP: followupActive,
          CHASE: chaseActive,
        },
        pending_wakeups: pendingWakeups ?? 0,
        stuck_wakeups: stuckWakeups ?? 0,
        capabilities: [
          'pause_escalate_apis',
          'active_instances_dashboard',
          'crm_update_auto_rerun',
          'manual_followup_trigger',
          'message_variety',
        ],
      },
    };
  } catch (e: any) {
    return {
      name: 'WhatsApp AI Agents',
      category: 'AI',
      status: 'down',
      responseTime: Date.now() - start,
      message: e.message || 'Agent health check failed',
      reason: `Could not verify WhatsApp agent stack: ${e.message}`,
      quickFix: { label: 'Open Bot Flow', action: 'external-link', actionPayload: { url: '/dashboard/super_admin/bot-flow' } },
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkCrmManagerOpsTables(): Promise<HealthCheck> {
  const start = Date.now();
  try {
    const { getSupabaseAdmin } = await import('@/lib/push/supabaseAdmin');
    const { supabaseAdmin } = getSupabaseAdmin();
    if (!supabaseAdmin) {
      return {
        name: 'CRM Manager Ops Tables',
        category: 'Operations',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Admin client unavailable',
        reason: 'Cannot verify crm_lead_tags / statuses / saved views / WA DND',
        lastChecked: new Date().toISOString(),
      };
    }

    const tables = ['crm_lead_tags', 'crm_lead_statuses', 'crm_lost_reasons', 'crm_saved_views', 'whatsapp_dnd_numbers'] as const;
    const missing: string[] = [];
    for (const table of tables) {
      const { error } = await supabaseAdmin.from(table).select('id').limit(1);
      if (error && /does not exist|relation|Could not find/i.test(String(error.message || ''))) {
        missing.push(table);
      }
    }

    const { error: loginGeoErr } = await supabaseAdmin
      .from('user_login_history')
      .select('id, ip_address, latitude, device_label')
      .limit(1);
    if (
      loginGeoErr &&
      /does not exist|relation|Could not find|column|ip_address|latitude|device_label/i.test(
        String(loginGeoErr.message || ''),
      )
    ) {
      missing.push('user_login_history.geo (330)');
    }

    if (missing.length) {
      return {
        name: 'CRM Manager Ops Tables',
        category: 'Operations',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: `Missing: ${missing.join(', ')}`,
        reason: 'Run CRM SQL migrations incl. database/330_user_login_history_geo.sql',
        quickFix: {
          label: 'Open SQL migrations',
          action: 'external-link',
          actionPayload: { url: '/dashboard/super_admin/system-monitor' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    return {
      name: 'CRM Manager Ops Tables',
      category: 'Operations',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: 'Tags, saved views, WA DND, login geo OK',
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'CRM Manager Ops Tables',
      category: 'Operations',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Check failed',
      reason: String(e?.message || e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkWhatsAppBulk(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'WhatsApp Bulk Send',
      category: 'Notifications',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify bulk WhatsApp tables: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const contacts = await client.from('wa_bulk_contacts').select('id', { count: 'exact', head: true });
    if (contacts.error) {
      const msg = contacts.error.message || 'Missing tables';
      const missing = /does not exist|relation|42P01|PGRST205/i.test(msg);
      return {
        name: 'WhatsApp Bulk Send',
        category: 'Notifications',
        status: missing ? 'down' : 'degraded',
        responseTime: Date.now() - start,
        message: missing ? 'Bulk WhatsApp tables missing' : 'Bulk WhatsApp check failed',
        reason: missing
          ? 'Run database/388_whatsapp_bulk_send.sql so contacts, segments, and campaigns can be stored.'
          : msg,
        quickFix: {
          label: 'Open Bulk WhatsApp',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/whatsapp-bulk' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    const buttons = await client.from('wa_bulk_button_flows').select('template_name', { count: 'exact', head: true });
    if (buttons.error && /does not exist|relation|42P01|PGRST205/i.test(buttons.error.message || '')) {
      return {
        name: 'WhatsApp Bulk Send',
        category: 'Notifications',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Campaign button bots are not ready',
        reason: 'Run database/391_whatsapp_bulk_fields_and_button_flows.sql so extra CSV columns and template button bots can be saved.',
        quickFix: {
          label: 'Open Bot Flow',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/bot-flow' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    const customFields = await client.from('wa_bulk_custom_fields').select('id', { count: 'exact', head: true });
    if (customFields.error && /does not exist|relation|42P01|PGRST205/i.test(customFields.error.message || '')) {
      return {
        name: 'WhatsApp Bulk Send',
        category: 'Notifications',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Upload columns are not saved as custom fields yet',
        reason: 'Run database/392_whatsapp_bulk_custom_fields.sql so CSV columns and hand-added fields can be stored.',
        quickFix: {
          label: 'Open Bulk WhatsApp',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/whatsapp-bulk' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    const accounts = await client.from('wa_bulk_accounts').select('id', { count: 'exact', head: true });
    if (accounts.error && /does not exist|relation|42P01|PGRST205/i.test(accounts.error.message || '')) {
      return {
        name: 'WhatsApp Bulk Send',
        category: 'Notifications',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Extra WhatsApp numbers cannot be saved yet',
        reason: 'Run database/394_whatsapp_bulk_accounts.sql so more than one WhatsApp account can be connected for bulk campaigns.',
        quickFix: {
          label: 'Open Bulk WhatsApp',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/whatsapp-bulk' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    const flowAccount = await client.from('bot_flows').select('account_phone').limit(1);
    if (flowAccount.error && /account_phone/i.test(flowAccount.error.message || '')) {
      return {
        name: 'WhatsApp Bulk Send',
        category: 'Notifications',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'WhatsApp flows are not split by number yet',
        reason: 'Run database/395_whatsapp_account_on_flows.sql so workflows and bot flows can belong to each connected WhatsApp number.',
        quickFix: {
          label: 'Open Bot Flow',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/bot-flow' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    return {
      name: 'WhatsApp Bulk Send',
      category: 'Notifications',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: `${contacts.count || 0} bulk contact${contacts.count === 1 ? '' : 's'} saved${accounts.error ? '' : `, ${accounts.count || 0} extra number${accounts.count === 1 ? '' : 's'}`}`,
      reason: 'wa_bulk_contacts is available. Bulk sends use the active connected WhatsApp number.',
      quickFix: {
        label: 'Open Bulk WhatsApp',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/whatsapp-bulk' },
      },
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'WhatsApp Bulk Send',
      category: 'Notifications',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Bulk WhatsApp check failed',
      reason: e?.message || 'Could not read wa_bulk_contacts.',
      lastChecked: new Date().toISOString(),
    };
  }
}

function calculateHealthScore(checks: HealthCheck[]): number {
  if (checks.length === 0) return 100;
  const weights: Record<string, number> = {
    Database: 22,
    Authentication: 18,
    Payments: 12,
    Notifications: 12,
    Commerce: 10,
    AI: 8,
    Operations: 6,
    Storage: 5,
    'Third Party': 4,
    'Background Jobs': 4,
    Security: 3,
    Compliance: 5,
    SEO: 3,
  };

  let totalWeight = 0;
  let weightedScore = 0;

  for (const check of checks) {
    const weight = weights[check.category] || 5;
    totalWeight += weight;
    if (check.status === 'healthy') weightedScore += weight;
    else if (check.status === 'degraded') weightedScore += weight * 0.5;
  }

  return totalWeight > 0 ? Math.round((weightedScore / totalWeight) * 100) : 100;
}

async function checkWhatsAppWorkflows(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'WhatsApp Workflow Builder',
      category: 'WhatsApp',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'Cannot check (DB unavailable)',
      reason: configError || 'No admin client',
      quickFix: {
        label: 'Open Workflow Builder',
        action: 'external-link',
        actionPayload: { url: '/dashboard/super_admin/whatsapp-workflows' },
      },
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { error: flowsErr } = await checkWithTimeout(() =>
      client.from('bot_flows').select('id', { count: 'exact', head: true }),
    );
    if (flowsErr) {
      return {
        name: 'WhatsApp Workflow Builder',
        category: 'WhatsApp',
        status: 'down',
        responseTime: Date.now() - start,
        message: 'bot_flows table missing/unreadable',
        reason: flowsErr.message,
        quickFix: {
          label: 'Open Bot Flow',
          action: 'external-link',
          actionPayload: { url: '/dashboard/super_admin/bot-flow' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    const { error: runsErr } = await checkWithTimeout(() =>
      client.from('bot_flow_runs').select('id', { count: 'exact', head: true }),
    );
    const responseTime = Date.now() - start;
    if (runsErr && (/does not exist|42P01/i.test(String(runsErr.message || '')) || runsErr.code === '42P01')) {
      return {
        name: 'WhatsApp Workflow Builder',
        category: 'WhatsApp',
        status: 'degraded',
        responseTime,
        message: 'Flows OK — run migration 315 for executions',
        reason: 'bot_flow_runs table missing. Apply database/315_whatsapp_workflow_builder.sql',
        quickFix: {
          label: 'Open Workflow Builder',
          action: 'external-link',
          actionPayload: { url: '/dashboard/super_admin/whatsapp-workflows' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    return {
      name: 'WhatsApp Workflow Builder',
      category: 'WhatsApp',
      status: 'healthy',
      responseTime,
      message: 'Bot flows + execution log ready',
      reason: 'Synced with admin Workflow Builder / Bot Flow canvas and inbound WhatsApp executor',
      quickFix: {
        label: 'Open Workflow Builder',
        action: 'external-link',
        actionPayload: { url: '/dashboard/super_admin/whatsapp-workflows' },
      },
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'WhatsApp Workflow Builder',
      category: 'WhatsApp',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Workflow check failed',
      reason: e?.message || 'Unknown error',
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkTelecallerCallbackReminders(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Telecaller Callback Reminders',
      category: 'Operations',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'Cannot check (DB unavailable)',
      reason: configError || 'No admin client',
      quickFix: {
        label: 'Open Reminders',
        action: 'external-link',
        actionPayload: { url: '/dashboard/telecaller/followups' },
      },
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const nowIso = new Date().toISOString();
    const { count, error } = await checkWithTimeout(() =>
      client
        .from('telecaller_follow_ups')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'PENDING')
        .lt('scheduled_time', nowIso)
        .eq('reminder_sent', false),
    );

    if (error) {
      const msg = String(error.message || '');
      if (/relation|does not exist|telecaller_follow_ups/i.test(msg)) {
        return {
          name: 'Telecaller Callback Reminders',
          category: 'Operations',
          status: 'degraded',
          responseTime: Date.now() - start,
          message: 'Follow-ups table missing',
          reason: msg,
          lastChecked: new Date().toISOString(),
        };
      }
      return {
        name: 'Telecaller Callback Reminders',
        category: 'Operations',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Could not query overdue reminders',
        reason: msg,
        lastChecked: new Date().toISOString(),
      };
    }

    const overdue = Number(count || 0);
    const cronOk = Boolean(process.env.CRON_SECRET || process.env.NOTIFICATION_CRON_SECRET);
    if (!cronOk) {
      return {
        name: 'Telecaller Callback Reminders',
        category: 'Operations',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'CRON_SECRET missing — reminder cron cannot auth',
        reason: 'Set CRON_SECRET for /api/cron/notifications?task=followup_reminder',
        quickFix: {
          label: 'Open Reminders',
          action: 'external-link',
          actionPayload: { url: '/dashboard/telecaller/followups' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    return {
      name: 'Telecaller Callback Reminders',
      category: 'Operations',
      status: overdue > 25 ? 'degraded' : 'healthy',
      responseTime: Date.now() - start,
      message:
        overdue > 0
          ? `${overdue} overdue callback(s) without reminder_sent`
          : 'Callback reminder cron wired (every 5 min)',
      reason: overdue > 25 ? 'Many overdue unsent reminders — check cron logs' : undefined,
      quickFix: {
        label: 'Open Reminders',
        action: 'external-link',
        actionPayload: { url: '/dashboard/telecaller/followups' },
      },
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'Telecaller Callback Reminders',
      category: 'Operations',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Reminder check failed',
      reason: e?.message || String(e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkWhatsAppChatReads(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'WhatsApp Inbox Read State',
      category: 'WhatsApp',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'Cannot check (DB unavailable)',
      reason: configError || 'No admin client',
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { error } = await checkWithTimeout(() =>
      client.from('whatsapp_chat_reads').select('phone', { count: 'exact', head: true }),
    );
    const responseTime = Date.now() - start;
    if (error && (/does not exist|42P01/i.test(String(error.message || '')) || error.code === '42P01')) {
      return {
        name: 'WhatsApp Inbox Read State',
        category: 'WhatsApp',
        status: 'degraded',
        responseTime,
        message: 'Read receipts table missing',
        reason: 'whatsapp_chat_reads missing. Apply database/318_whatsapp_chat_reads.sql so unread badges clear after opening a chat.',
        quickFix: {
          label: 'Open WhatsApp Inbox',
          action: 'external-link',
          actionPayload: { url: '/dashboard/lead_manager' },
        },
        lastChecked: new Date().toISOString(),
      };
    }
    if (error) {
      return {
        name: 'WhatsApp Inbox Read State',
        category: 'WhatsApp',
        status: 'degraded',
        responseTime,
        message: 'Read table unreadable',
        reason: error.message,
        lastChecked: new Date().toISOString(),
      };
    }
    return {
      name: 'WhatsApp Inbox Read State',
      category: 'WhatsApp',
      status: 'healthy',
      responseTime,
      message: 'Unread clear-on-open ready',
      reason: 'whatsapp_chat_reads table is available for per-user inbox read receipts.',
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'WhatsApp Inbox Read State',
      category: 'WhatsApp',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Check failed',
      reason: e?.message || String(e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkTelecallerLeadsShiftSummary(): Promise<HealthCheck> {
  const start = Date.now();
  const cronSecret = Boolean(process.env.CRON_SECRET || process.env.NOTIFICATION_CRON_SECRET);
  const { client } = getAdminClient();

  if (!cronSecret) {
    return {
      name: 'Telecaller Leads Shift WA',
      category: 'WhatsApp',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'CRON_SECRET missing',
      reason: 'Shift summary cron at 7pm IST needs CRON_SECRET to run /api/cron/telecaller-leads-shift-summary.',
      lastChecked: new Date().toISOString(),
    };
  }

  if (!client) {
    return {
      name: 'Telecaller Leads Shift WA',
      category: 'WhatsApp',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'DB unavailable for telecaller check',
      reason: 'Cannot verify TELECALLER role / users for shift lead summary.',
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { data: roleRow, error: roleErr } = await checkWithTimeout(() =>
      client.from('roles').select('id').eq('role_code', 'TELECALLER').maybeSingle(),
    );
    if (roleErr || !roleRow?.id) {
      return {
        name: 'Telecaller Leads Shift WA',
        category: 'WhatsApp',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'TELECALLER role missing',
        reason: roleErr?.message || 'roles.role_code=TELECALLER not found',
        lastChecked: new Date().toISOString(),
      };
    }
    const { count, error } = await checkWithTimeout(() =>
      client
        .from('users_login')
        .select('id', { count: 'exact', head: true })
        .eq('role_id', roleRow.id),
    );
    if (error) {
      return {
        name: 'Telecaller Leads Shift WA',
        category: 'WhatsApp',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Cannot count telecallers',
        reason: error.message,
        lastChecked: new Date().toISOString(),
      };
    }

    const [lastRun, template] = await Promise.all([
      loadTelecallerLeadsShiftLastRun(),
      getTelecallerLeadsShiftTemplateStatus().catch(() => null),
    ]);
    const lastAt = lastRun?.at ? new Date(lastRun.at).getTime() : 0;
    const hoursSince = lastAt ? (Date.now() - lastAt) / 36e5 : Infinity;
    const missedDaily = !lastAt || hoursSince > 36;
    const sendFailed = Boolean(lastRun && lastRun.sent === 0 && (lastRun.error || lastRun.errors?.length));
    const templateReady = Boolean(template?.canSendTemplate);
    const status: ServiceStatus = sendFailed || missedDaily ? 'degraded' : 'healthy';
    const lastLabel = lastAt
      ? new Date(lastRun!.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
      : 'never';

    return {
      name: 'Telecaller Leads Shift WA',
      category: 'WhatsApp',
      status,
      responseTime: Date.now() - start,
      message: missedDaily
        ? `Not sending · last run ${lastLabel}`
        : `Last send ${lastLabel} · ${lastRun?.sent ?? 0} WA · ${(count || 0)} TCs`,
      reason: sendFailed
        ? `Last send failed: ${lastRun?.error || lastRun?.errors?.[0] || 'unknown'}`
        : missedDaily
          ? 'Daily 7:00 PM IST WhatsApp (Mahendra / Ajit lead counts) has not run. Vercel cron must include /api/cron/telecaller-leads-shift-summary. Use WhatsApp Cron → Run now to send today.'
          : templateReady
            ? 'Vercel cron 13:30 UTC (7:00 PM IST). Recipients = system alert WhatsApp numbers.'
            : 'Cron is running but template telecaller_leads_shift_report is not APPROVED — text fallback can fail outside 24h chat window. Create/sync template on WhatsApp Cron.',
      quickFix: {
        label: 'WhatsApp Cron',
        action: 'internal-link',
        actionPayload: { href: '/dashboard/super_admin/whatsapp-cron' },
      },
      lastChecked: new Date().toISOString(),
      details: {
        telecallerCount: count || 0,
        cronPath: '/api/cron/telecaller-leads-shift-summary',
        lastRun,
        templateReady,
      },
    };
  } catch (e: any) {
    return {
      name: 'Telecaller Leads Shift WA',
      category: 'WhatsApp',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Check failed',
      reason: e?.message || String(e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkDltSms(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'DLT SMS (TRAI)',
      category: 'Notifications',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot verify DLT SMS tables: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const [entityRes, headersRes, templatesRes, tmRes] = await Promise.all([
      client.from('dlt_sms_entity').select('pe_id, entity_status').eq('config_key', 'default').maybeSingle(),
      client.from('dlt_sms_headers').select('id, status', { count: 'exact' }),
      client.from('dlt_sms_templates').select('id, kind, status, event_key, dlt_template_id, provider_template_id'),
      client.from('dlt_sms_telemarketers').select('id, is_primary, is_active, api_url, api_key'),
    ]);
    const responseTime = Date.now() - start;
    const err = entityRes.error || headersRes.error || templatesRes.error || tmRes.error;
    if (err) {
      const missing = /does not exist|relation|42P01|PGRST205/i.test(err.message);
      return {
        name: 'DLT SMS (TRAI)',
        category: 'Notifications',
        status: 'down',
        responseTime,
        message: missing ? 'Migration not applied' : `Query failed: ${err.message}`,
        reason: missing
          ? 'Tables dlt_sms_* missing. Run database/352_dlt_sms.sql'
          : err.message,
        quickFix: {
          label: 'Open DLT SMS',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/dlt-sms' },
        },
        lastChecked: new Date().toISOString(),
      };
    }

    const entity = entityRes.data as { pe_id?: string; entity_status?: string } | null;
    const headers = headersRes.data || [];
    const templates = templatesRes.data || [];
    const tms = tmRes.data || [];
    const approvedHeaders = headers.filter((h: any) => h.status === 'APPROVED').length;
    const approvedContent = templates.filter(
      (t: any) =>
        t.kind === 'CONTENT' &&
        t.status === 'APPROVED' &&
        String(t.dlt_template_id || t.provider_template_id || '').trim(),
    ).length;
    const primaryTm = tms.some(
      (t: any) => t.is_primary && t.is_active && String(t.api_url || t.api_key || '').trim(),
    );
    const otpTemplateReady = templates.some(
      (t: any) =>
        t.kind === 'CONTENT' &&
        t.status === 'APPROVED' &&
        t.event_key === 'OTP_VERIFICATION' &&
        String(t.dlt_template_id || '').trim(),
    );
    const peOk = Boolean(entity?.pe_id) && entity?.entity_status === 'APPROVED';

    let status: ServiceStatus = 'healthy';
    let message = 'DLT registry ready to send';
    let reason = 'PE, approved header, OTP template, and WhySMS gateway are configured.';
    if (!peOk || approvedHeaders === 0 || approvedContent === 0 || !primaryTm || !otpTemplateReady) {
      status = 'degraded';
      const missingBits = [
        !peOk ? 'approved PE ID' : '',
        approvedHeaders === 0 ? 'approved header' : '',
        approvedContent === 0 ? 'approved content template + DLT ID' : '',
        !otpTemplateReady ? 'approved OTP_VERIFICATION template' : '',
        !primaryTm ? 'WhySMS HTTP pipe' : '',
      ].filter(Boolean);
      message = `Setup incomplete: ${missingBits.join(', ')}`;
      reason =
        'Approve the OTP_VERIFICATION template, paste its DLT ID, and keep the WhySMS gateway URL and key on the primary telemarketer.';
    }

    return {
      name: 'DLT SMS (TRAI)',
      category: 'Notifications',
      status,
      responseTime,
      message,
      reason,
      quickFix: {
        label: 'Open DLT SMS',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/dlt-sms' },
      },
      lastChecked: new Date().toISOString(),
      details: {
        peId: entity?.pe_id || '',
        entityStatus: entity?.entity_status || 'NOT_REGISTERED',
        approvedHeaders,
        approvedContent,
        otpTemplateReady,
        telemarketers: tms.length,
        hasPrimaryGateway: primaryTm,
      },
    };
  } catch (e: any) {
    return {
      name: 'DLT SMS (TRAI)',
      category: 'Notifications',
      status: 'down',
      responseTime: Date.now() - start,
      message: e?.message || 'Check failed',
      reason: String(e?.message || e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkMetaAdsMcp(): Promise<HealthCheck> {
  const start = Date.now();
  const quickFix = {
    label: 'Open Meta Ads MCP',
    action: 'internal-link' as const,
    actionPayload: { url: '/dashboard/super_admin/meta-ads-mcp' },
  };
  try {
    const settings = await getMetaAdsSettings();
    if (!settings.accessToken) {
      return {
        name: 'Meta Ads MCP',
        category: 'AI',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Ad account not connected',
        reason: 'Paste a System User token + act_ account ID on Super Admin → Meta Ads MCP.',
        quickFix,
        lastChecked: new Date().toISOString(),
      };
    }
    const probePath = settings.accountId || 'me';
    const probe = await checkWithTimeout(() =>
      graphGet(probePath, { fields: settings.accountId ? 'id,name,account_status,currency' : 'id,name' }),
    );
    const name = (probe as { name?: string })?.name || settings.accountId || 'Meta user';
    return {
      name: 'Meta Ads MCP',
      category: 'AI',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: settings.accountId ? `Connected · ${name}` : `Token valid · ${name} (add account ID)`,
      reason: 'Marketing API is reachable. Super Admin can load spend and campaigns.',
      quickFix,
      lastChecked: new Date().toISOString(),
      details: { accountId: settings.accountId || null, fromEnv: settings.fromEnv },
    };
  } catch (e: any) {
    return {
      name: 'Meta Ads MCP',
      category: 'AI',
      status: 'down',
      responseTime: Date.now() - start,
      message: e?.message || 'Graph API failed',
      reason: String(e?.message || e),
      quickFix,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkGoogleAdsFundsAlert(): Promise<HealthCheck> {
  const start = Date.now();
  const quickFix = {
    label: 'Open Google Ads Funds',
    action: 'internal-link' as const,
    actionPayload: { url: '/dashboard/super_admin/google-ads-mcp?section=funds' },
  };
  try {
    const [snapshot, numbers] = await Promise.all([
      getGoogleAdsFundsAlertSnapshot(),
      getEnabledSystemAlertWhatsAppNumbers(),
    ]);
    const remaining = snapshot.last_remaining;
    const isLow = remaining != null && remaining < snapshot.threshold;
    const templateReady = Boolean(snapshot.template?.canSendTemplate);
    const status: ServiceStatus = !snapshot.enabled
      ? 'degraded'
      : !numbers.length
        ? 'degraded'
        : isLow
          ? 'degraded'
          : !templateReady
            ? 'degraded'
            : 'healthy';
    const message = !snapshot.enabled
      ? 'Funds WhatsApp alert is off'
      : !numbers.length
        ? 'No WhatsApp alert numbers'
        : !templateReady
          ? `Template ${snapshot.template?.metaStatus || 'not created'}`
          : remaining == null
            ? 'Waiting for first funds check'
            : isLow
              ? `Low funds · ₹${Math.round(remaining).toLocaleString('en-IN')}`
              : `₹${Math.round(remaining).toLocaleString('en-IN')} remaining`;
    const reason = !snapshot.enabled
      ? 'google_ads_funds_alert_enabled is false. Turn it on in system_settings to WhatsApp when remaining ≤ ₹1,000.'
      : !numbers.length
        ? 'Add numbers on Super Admin → WhatsApp Cron (system alert numbers). Cron will skip until then.'
        : !templateReady
          ? 'Create/approve google_ads_funds_alert on WhatsApp Cron. Text-only works inside 24h WhatsApp window; template is needed for 24/7.'
          : remaining == null
            ? 'Cron /api/cron/google-ads-funds-alert has not stored a remaining balance yet. Invoice accounts never get a prepaid remaining.'
            : isLow
              ? `Google Ads remaining is below ₹${snapshot.threshold.toLocaleString('en-IN')}. Top up Billing & payments. Last WhatsApp: ${snapshot.last_sent_at || 'not sent yet'}.`
              : `Prepaid remaining is above ₹${snapshot.threshold.toLocaleString('en-IN')}. Cron checks every 3 hours.`;
    return {
      name: 'Google Ads Funds Alert',
      category: 'AI',
      status,
      responseTime: Date.now() - start,
      message,
      reason,
      quickFix,
      lastChecked: new Date().toISOString(),
      details: { ...snapshot, whatsapp_numbers: numbers.length },
    };
  } catch (e: any) {
    return {
      name: 'Google Ads Funds Alert',
      category: 'AI',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Funds alert check failed',
      reason: String(e?.message || e),
      quickFix,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkGoogleAdsMcp(): Promise<HealthCheck> {
  const start = Date.now();
  const quickFix = {
    label: 'Open Google Ads',
    action: 'internal-link' as const,
    actionPayload: { url: '/dashboard/super_admin/google-ads-mcp' },
  };
  try {
    const settings = await getGoogleAdsSettings();
    if (!settings.developerToken || !settings.refreshToken) {
      return {
        name: 'Google Ads MCP',
        category: 'AI',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Ads API not connected',
        reason: 'Set GOOGLE_ADS_* and Super Admin → Google Ads → Connect with Google (Ads scope).',
        quickFix,
        lastChecked: new Date().toISOString(),
      };
    }
    const customers = await checkWithTimeout(() => listAccessibleCustomerIds());
    const label = settings.customerId ? formatAdsCustomerId(settings.customerId) : `${customers.length} accessible`;
    return {
      name: 'Google Ads MCP',
      category: 'AI',
      status: 'healthy',
      responseTime: Date.now() - start,
      message: `Connected · ${label}`,
      reason: 'Google Ads API is reachable. Super Admin can load spend and campaigns.',
      quickFix,
      lastChecked: new Date().toISOString(),
      details: {
        customerId: settings.customerId || null,
        loginCustomerId: settings.loginCustomerId || null,
        fromEnv: settings.fromEnv,
        accessible: customers.length,
      },
    };
  } catch (e: any) {
    return {
      name: 'Google Ads MCP',
      category: 'AI',
      status: 'down',
      responseTime: Date.now() - start,
      message: e?.message || 'Google Ads API failed',
      reason: String(e?.message || e),
      quickFix,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkMcpRemote(): Promise<HealthCheck> {
  const start = Date.now();
  const url = `${MCP_PUBLIC_ORIGIN}/api/mcp`;
  const asUrl = `${MCP_PUBLIC_ORIGIN}/.well-known/oauth-authorization-server`;
  const prUrl = `${MCP_PUBLIC_ORIGIN}/.well-known/oauth-protected-resource/api/mcp`;
  const quickFix = {
    label: 'Open MyFNG MCP',
    action: 'internal-link' as const,
    actionPayload: { url: '/dashboard/super_admin/myfng-mcp' },
  };
  try {
    const token = await getMcpHttpToken();
    const signal = AbortSignal.timeout(8000);
    const [asRes, prRes, mcpRes] = await Promise.all([
      fetch(asUrl, { signal, cache: 'no-store' }),
      fetch(prUrl, { signal, cache: 'no-store' }),
      fetch(url, { signal, cache: 'no-store' }),
    ]);
    const www = mcpRes.headers.get('www-authenticate') || '';
    const discoveryOk = asRes.ok && prRes.ok;
    const challengeOk = mcpRes.status === 401 && /resource_metadata=/i.test(www);
    const responseTime = Date.now() - start;

    if (!discoveryOk) {
      return {
        name: 'MyFNG MCP (Claude)',
        category: 'AI',
        status: 'down',
        responseTime,
        message: 'Claude OAuth discovery endpoints are missing',
        reason: `AS ${asRes.status} · PR ${prRes.status}. Deploy the MCP OAuth well-known routes, then reconnect in Claude.`,
        quickFix,
        lastChecked: new Date().toISOString(),
        details: { url, asUrl, prUrl, asStatus: asRes.status, prStatus: prRes.status },
      };
    }

    if (!challengeOk) {
      return {
        name: 'MyFNG MCP (Claude)',
        category: 'AI',
        status: 'degraded',
        responseTime,
        message: 'MCP is up but the 401 OAuth challenge is incomplete',
        reason: `MCP returned ${mcpRes.status} without resource_metadata. Claude cannot find the authorization server.`,
        quickFix,
        lastChecked: new Date().toISOString(),
        details: { url, mcpStatus: mcpRes.status, wwwAuthenticate: www },
      };
    }

    return {
      name: 'MyFNG MCP (Claude)',
      category: 'AI',
      status: 'healthy',
      responseTime,
      message: `Claude OAuth ready · ${url}`,
      reason: token
        ? 'Discovery + 401 challenge OK. Claude.ai uses Connect / Approve. Bearer token is optional for Cursor.'
        : 'Discovery + 401 challenge OK. Claude.ai uses Connect / Approve.',
      quickFix,
      lastChecked: new Date().toISOString(),
      details: { url, hasToken: Boolean(token), oauth: true },
    };
  } catch (e: any) {
    return {
      name: 'MyFNG MCP (Claude)',
      category: 'AI',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Check failed',
      reason: String(e?.message || e),
      quickFix,
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkDpdpCompliance(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'DPDP consent & rights',
      category: 'Compliance',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: configError || 'Cannot verify DPDP tables',
      lastChecked: new Date().toISOString(),
    };
  }
  try {
    const [consents, rights] = await Promise.all([
      client.from('dpdp_consent_records').select('id', { count: 'exact', head: true }),
      client.from('data_rights_requests').select('id', { count: 'exact', head: true }),
    ]);
    const responseTime = Date.now() - start;
    if (consents.error || rights.error) {
      return {
        name: 'DPDP consent & rights',
        category: 'Compliance',
        status: 'down',
        responseTime,
        message: consents.error?.message || rights.error?.message || 'Tables missing',
        reason: 'Run database/356_dpdp_consent_and_rights.sql so consent and data-rights requests persist.',
        lastChecked: new Date().toISOString(),
        quickFix: { label: 'Open Data Rights inbox', action: 'internal-link', actionPayload: { href: '/dashboard/super_admin/compliance-reports?section=rights' } },
      };
    }
    return {
      name: 'DPDP consent & rights',
      category: 'Compliance',
      status: 'healthy',
      responseTime,
      message: `Consent log ${consents.count || 0} · rights requests ${rights.count || 0}`,
      reason: 'dpdp_consent_records and data_rights_requests are available.',
      lastChecked: new Date().toISOString(),
      details: { consents: consents.count || 0, rights: rights.count || 0 },
      quickFix: { label: 'Open Data Rights inbox', action: 'internal-link', actionPayload: { href: '/dashboard/super_admin/compliance-reports?section=rights' } },
    };
  } catch (e: any) {
    return {
      name: 'DPDP consent & rights',
      category: 'Compliance',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Check failed',
      reason: e?.message || String(e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkWebsiteTracking(): Promise<HealthCheck> {
  const start = Date.now();
  try {
    const { supabaseAdmin } = getSupabaseAdmin();
    if (!supabaseAdmin) {
      return {
        name: 'Website tracking scripts',
        category: 'Third Party',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Admin DB client missing',
        reason: 'Cannot read website_tracking_scripts / product_analytics_config.',
        lastChecked: new Date().toISOString(),
      };
    }
    const { loadProductAnalyticsConfig } = await import('@/lib/analytics/productAnalyticsConfig');
    const { loadWebsiteTrackingScripts } = await import('@/lib/analytics/websiteTrackingScripts');
    const analytics = await loadProductAnalyticsConfig(supabaseAdmin, { bypassCache: true });
    const scripts = await loadWebsiteTrackingScripts(supabaseAdmin);
    const enabledCustom = scripts.custom.filter((row) => row.enabled);
    const emptyEnabled = enabledCustom.filter((row) => !String(row.html || '').trim());
    const responseTime = Date.now() - start;
    if (emptyEnabled.length > 0) {
      return {
        name: 'Website tracking scripts',
        category: 'Third Party',
        status: 'degraded',
        responseTime,
        message: `${emptyEnabled.length} enabled snippet(s) have empty code`,
        reason: 'Turn them off or paste Head/Body HTML in Tracking Scripts.',
        lastChecked: new Date().toISOString(),
        quickFix: {
          label: 'Open Tracking Scripts',
          action: 'internal-link',
          actionPayload: { url: '/dashboard/super_admin/tracking-scripts' },
        },
      };
    }
    return {
      name: 'Website tracking scripts',
      category: 'Third Party',
      status: 'healthy',
      responseTime,
      message: `GTM ${analytics.web_tracking.gtm_container_id} · OpenAI Ads ${analytics.web_tracking.openai_ads_pixel_id} · ${enabledCustom.length} custom snippet(s)`,
      reason: 'Built-in GTM/GA4/Pixel/OpenAI Ads plus optional Head/Body snippets from Super Admin → Tracking Scripts.',
      lastChecked: new Date().toISOString(),
      details: {
        gtm: analytics.web_tracking.gtm_container_id,
        ga4: analytics.firebase.web_measurement_id,
        openai_ads: analytics.web_tracking.openai_ads_pixel_id,
        openai_ads_enabled: scripts.openai_ads_enabled !== false,
        custom: enabledCustom.length,
      },
      quickFix: {
        label: 'Open Tracking Scripts',
        action: 'internal-link',
        actionPayload: { url: '/dashboard/super_admin/tracking-scripts' },
      },
    };
  } catch (e: any) {
    return {
      name: 'Website tracking scripts',
      category: 'Third Party',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Check failed',
      reason: e?.message || String(e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkAutomobileNews(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  const openAi = Boolean(String(process.env.OPENAI_API_KEY || '').trim());
  const runDate = istDateString();
  const expected = automobileNewsSlotsDue();

  if (!client) {
    return {
      name: 'Automobile News Auto-Post',
      category: 'Background Jobs',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'DB unavailable',
      reason: `Cannot count today's automobile news: ${configError}`,
      lastChecked: new Date().toISOString(),
    };
  }

  if (!openAi) {
    return {
      name: 'Automobile News Auto-Post',
      category: 'Background Jobs',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'OPENAI_API_KEY missing',
      reason: 'The daily 10-story automobile news cron cannot write stories without OPENAI_API_KEY.',
      quickFix: {
        label: 'Check Environment Variables',
        action: 'check-env',
        actionPayload: { vars: ['OPENAI_API_KEY'] },
      },
      lastChecked: new Date().toISOString(),
    };
  }

  try {
    const { data, error } = await client
      .from('blogs')
      .select('seo_data')
      .eq('status', 'published')
      .filter('seo_data->>ai_daily_news_date', 'eq', runDate)
      .order('published_at', { ascending: false })
      .limit(20);
    if (error) throw new Error(error.message);

    const posted = (data || []).filter((row: any) => {
      const seo = row?.seo_data || {};
      return seo.ai_daily_news === true && String(seo.ai_daily_news_date || '') === runDate;
    }).length;

    let crononActive: boolean | null = null;
    try {
      const cronRes = await client
        .schema('cron')
        .from('job')
        .select('jobname, active')
        .eq('jobname', 'automobile-news-auto-post')
        .maybeSingle();
      if (!cronRes.error) crononActive = cronRes.data ? Boolean((cronRes.data as any).active) : false;
    } catch {
      crononActive = null;
    }

    const behind = posted < expected;
    const finishedLate = expected >= 10 && posted < 10;
    const cronMissing = crononActive === false;
    const status: ServiceStatus = finishedLate || behind || cronMissing ? 'degraded' : 'healthy';
    const reason = cronMissing
      ? 'Supabase Cronon has no active automobile-news-auto-post job. Run database/383_automobile_news_pg_cron.sql with the real CRON_SECRET. Vercel cron is only the backup.'
      : finishedLate
        ? `Only ${posted} of 10 automobile news stories were posted for ${runDate}. Slots are every 30 minutes from 10:00 to 14:30 IST.`
        : behind
          ? `${posted} automobile news stories posted so far. ${expected} slots have already closed.`
          : `Automobile news posts one story every 30 minutes from 10:00 to 14:30 IST. A missed slot is retried on the next run. Today: ${posted}/10.`;

    return {
      name: 'Automobile News Auto-Post',
      category: 'Background Jobs',
      status,
      responseTime: Date.now() - start,
      message: `${posted}/10 stories today`,
      reason,
      quickFix: { label: 'Open Automobile News', action: 'internal-link', actionPayload: { url: '/automobile-news' } },
      lastChecked: new Date().toISOString(),
      details: { posted, quota: 10, expected, run_date: runDate, cronon_active: crononActive },
    };
  } catch (e: any) {
    return {
      name: 'Automobile News Auto-Post',
      category: 'Background Jobs',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: e?.message || 'Check failed',
      reason: e?.message || String(e),
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkWebsiteOfferPopup(): Promise<HealthCheck> {
  const start = Date.now();
  try {
    const { getWebsiteOfferPopups, isWebsiteOfferPopupLive } = await import('@/lib/website-offer-popup');
    const popups = await getWebsiteOfferPopups();
    const enabled = popups.filter((popup) => popup.enabled);
    const live = enabled.filter((popup) => isWebsiteOfferPopupLive(popup));
    const expired = enabled.filter((popup) => popup.ends_at && new Date(popup.ends_at).getTime() < Date.now());
    const stalled = enabled.length > 0 && live.length === 0 && expired.length > 0;
    return {
      name: 'Website Offer Popup',
      category: 'Operations',
      status: stalled ? 'degraded' : 'healthy',
      responseTime: Date.now() - start,
      message: live.length
        ? `${live.length} website popup${live.length === 1 ? '' : 's'} live`
        : enabled.length
          ? 'Website popups are on, but outside their start and expiry dates'
          : 'Website popups are turned off',
      reason: stalled ? 'Turn them off or move the expiry date in Website Popup.' : undefined,
      quickFix: { label: 'Open Website Popup', action: 'internal-link', actionPayload: { url: '/dashboard/super_admin/website-popup' } },
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'Website Offer Popup',
      category: 'Operations',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Website popup settings could not be read',
      reason: e?.message || 'system_settings read failed',
      quickFix: { label: 'Open Website Popup', action: 'internal-link', actionPayload: { url: '/dashboard/super_admin/website-popup' } },
      lastChecked: new Date().toISOString(),
    };
  }
}

async function checkPublicStatusPage(): Promise<HealthCheck> {
  const start = Date.now();
  const { client, configError } = getAdminClient();
  if (!client) {
    return {
      name: 'Public Status Page',
      category: 'Operations',
      status: 'down',
      responseTime: Date.now() - start,
      message: 'Configuration error',
      reason: configError || 'Admin client is not available, so /status cannot read incidents.',
      quickFix: { label: 'Open Public Status', action: 'internal-link', actionPayload: { url: '/dashboard/super_admin/status' } },
      lastChecked: new Date().toISOString(),
    };
  }
  try {
    const [incidents, updates, maintenance, sourceCol] = await Promise.all([
      (client as any).from('status_incidents').select('id', { count: 'exact', head: true }).neq('state', 'resolved'),
      (client as any).from('status_incident_updates').select('id').limit(1),
      (client as any).from('status_maintenances').select('id').limit(1),
      (client as any).from('status_incidents').select('source').limit(1),
    ]);
    const missing = [incidents.error, updates.error, maintenance.error].find((error) => {
      const code = String(error?.code || '');
      const message = String(error?.message || '');
      return code === '42P01' || code === 'PGRST205' || /does not exist|schema cache/i.test(message);
    });
    if (missing || incidents.error || updates.error || maintenance.error) {
      return {
        name: 'Public Status Page',
        category: 'Operations',
        status: 'degraded',
        responseTime: Date.now() - start,
        message: 'Incident tables are missing',
        reason: 'Customers can still see live checks on /status, but incidents cannot be saved until database/385_public_status_page.sql is applied.',
        quickFix: { label: 'Open Public Status', action: 'internal-link', actionPayload: { url: '/dashboard/super_admin/status' } },
        lastChecked: new Date().toISOString(),
      };
    }
    const openCount = Number(incidents.count || 0);
    const autoSourceReady = !sourceCol.error;
    const statusLevel = autoSourceReady ? 'healthy' : 'degraded';
    return {
      name: 'Public Status Page',
      category: 'Operations',
      status: statusLevel,
      responseTime: Date.now() - start,
      message: openCount
        ? `${openCount} open incident${openCount === 1 ? '' : 's'} on /status`
        : autoSourceReady
          ? 'Public status page is ready'
          : 'Auto incident history needs migration 408',
      reason: autoSourceReady
        ? 'status_incidents + cron /api/cron/status-probe-sync log automatic slowdowns to Past incidents.'
        : 'Run database/408_status_incidents_auto_source.sql so orange/green from live checks is saved to Past incidents.',
      quickFix: { label: 'Open Public Status', action: 'internal-link', actionPayload: { url: '/dashboard/super_admin/status' } },
      lastChecked: new Date().toISOString(),
    };
  } catch (e: any) {
    return {
      name: 'Public Status Page',
      category: 'Operations',
      status: 'degraded',
      responseTime: Date.now() - start,
      message: 'Status page check failed',
      reason: e?.message || 'Could not read public status tables.',
      quickFix: { label: 'Open Public Status', action: 'internal-link', actionPayload: { url: '/dashboard/super_admin/status' } },
      lastChecked: new Date().toISOString(),
    };
  }
}

/** Shared by System Monitor UI and cron WhatsApp health alerts. */
export async function runSystemMonitorChecks(): Promise<HealthCheck[]> {
  return Promise.all([
    checkDatabase(),
    checkSupabaseAuth(),
    checkSupabaseStorage(),
    checkWhatsAppAPI(),
    checkRazorpay(),
    checkFirebase(),
    checkPushCampaigns(),
    checkWhatsAppBulk(),
    checkPushDevices(),
    checkDltSms(),
    checkMcpRemote(),
    checkMetaAdsMcp(),
    checkGoogleAdsMcp(),
    checkGoogleAdsFundsAlert(),
    checkEmailService(),
    checkWalletSystem(),
    checkAdvanceCoupons(),
    checkLinkManager(),
    checkSmartTools(),
    checkUniversalLink(),
    checkAppAssociationFiles(),
    checkTelecallerLeadWhatsApp(),
    checkTelecallerCrmPermissions(),
    checkTelecallerCallbackReminders(),
    checkCrmManagerOpsTables(),
    checkTelecallerLeadsShiftSummary(),
    checkRsaLeads(),
    checkOpenAI(),
    checkMisaAiMonitoring(),
    checkWhatsAppAgents(),
    checkWhatsAppWorkflows(),
    checkWhatsAppChatReads(),
    checkGoogleMaps(),
    checkBookingWonSheet(),
    checkCronJobs(),
    checkFeatureCrons(),
    checkDailyBlog(),
    checkAutomobileNews(),
    checkWorkshopListing(),
    checkCompetitorIntel(),
    checkSitemap(),
    checkSSL(),
    checkSARVTelephony(),
    checkSmartfloClickToCall(),
    checkSmartfloRecordings(),
    checkSmartfloDialSessions(),
    checkCallIntelligence(),
    checkCrmMlDl(),
    checkDpdpCompliance(),
    checkWebsiteTracking(),
    checkWebsiteOfferPopup(),
    checkPublicStatusPage(),
  ]);
}

export async function GET() {
  try {
    const supabase = await createClient();
    const auth = await assertSuperAdmin(supabase);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const checks = await runSystemMonitorChecks();

    const healthScore = calculateHealthScore(checks);
    const downServices = checks.filter(c => c.status === 'down');
    const degradedServices = checks.filter(c => c.status === 'degraded');
    const healthyServices = checks.filter(c => c.status === 'healthy');

    const categories = [...new Set(checks.map(c => c.category))];
    const categoryStats = categories.map(cat => {
      const catChecks = checks.filter(c => c.category === cat);
      const status: ServiceStatus = catChecks.some(c => c.status === 'down')
        ? 'down'
        : catChecks.some(c => c.status === 'degraded')
          ? 'degraded'
          : 'healthy';
      return { category: cat, status, total: catChecks.length, healthy: catChecks.filter(c => c.status === 'healthy').length };
    });

    const [clickCfg, metaAds, googleAds, mcpToken, alertNumbers] = await Promise.all([
      getClickToCallConfig(),
      getMetaAdsSettings(),
      getGoogleAdsSettings(),
      getMcpHttpToken(),
      getEnabledSystemAlertWhatsAppNumbers().catch(() => [] as string[]),
    ]);

    // Env OR admin/DB settings — Click-to-Call / Meta Ads / MCP live in system_settings.
    const envStatus = {
      NEXT_PUBLIC_SUPABASE_URL: !!process.env.NEXT_PUBLIC_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
      WHATSAPP_PHONE_NUMBER_ID: !!process.env.WHATSAPP_PHONE_NUMBER_ID,
      WHATSAPP_ACCESS_TOKEN: !!process.env.WHATSAPP_ACCESS_TOKEN,
      RAZORPAY_KEY_ID: !!process.env.RAZORPAY_KEY_ID,
      RAZORPAY_KEY_SECRET: !!process.env.RAZORPAY_KEY_SECRET,
      FIREBASE_PROJECT_ID: !!(process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID),
      CRON_SECRET: !!(process.env.CRON_SECRET || process.env.CRON_SECRET_TOKEN),
      OPENAI_API_KEY: !!process.env.OPENAI_API_KEY,
      OPENAI_ADMIN_API_KEY: !!(process.env.OPENAI_ADMIN_API_KEY || process.env.OPENAI_ADMIN_KEY),
      GOOGLE_MAPS_API_KEY: !!(process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY),
      SYSTEM_ALERT_WHATSAPP_NUMBERS:
        ADMIN_WHATSAPP_NUMBERS.length > 0 || alertNumbers.length > 0,
      ANDROID_APP_LINK_SHA256: !!String(process.env.ANDROID_APP_LINK_SHA256 || '').trim(),
      CLICK_TO_CALL_GATEWAY_URL: Boolean(
        String(process.env.CLICK_TO_CALL_GATEWAY_URL || clickCfg.gateway_url || '').trim(),
      ),
      CLICK_TO_CALL_DID: Boolean(String(process.env.CLICK_TO_CALL_DID || clickCfg.did || '').trim()),
      SMARTFLO_API_TOKEN: Boolean(
        String(process.env.SMARTFLO_API_TOKEN || clickCfg.smartflo_api_token || '').trim(),
      ),
      DLT_SMS_ADMIN: true,
      MYFNG_MCP_TOKEN: Boolean(String(process.env.MYFNG_MCP_TOKEN || mcpToken || '').trim()),
      META_ADS_ACCESS_TOKEN: Boolean(
        String(process.env.META_ADS_ACCESS_TOKEN || metaAds.accessToken || '').trim(),
      ),
      META_ADS_ACCOUNT_ID: Boolean(
        String(process.env.META_ADS_ACCOUNT_ID || metaAds.accountId || '').trim(),
      ),
      GOOGLE_ADS_DEVELOPER_TOKEN: Boolean(
        String(process.env.GOOGLE_ADS_DEVELOPER_TOKEN || googleAds.developerToken || '').trim(),
      ),
      GOOGLE_ADS_CUSTOMER_ID: Boolean(
        String(process.env.GOOGLE_ADS_CUSTOMER_ID || googleAds.customerId || '').trim(),
      ),
      GOOGLE_ADS_REFRESH_TOKEN: Boolean(
        String(process.env.GOOGLE_ADS_REFRESH_TOKEN || googleAds.refreshToken || '').trim(),
      ),
    };

    const healthAlertTemplate = await getHealthAlertTemplateStatus();

    return NextResponse.json({
      healthScore,
      overallStatus: downServices.length > 0 ? 'critical' : degradedServices.length > 0 ? 'warning' : 'operational',
      summary: {
        total: checks.length,
        healthy: healthyServices.length,
        degraded: degradedServices.length,
        down: downServices.length,
      },
      categories: categoryStats,
      checks,
      envStatus,
      healthAlertTemplate,
      templatePreview: SYSTEM_HEALTH_ALERT_TEMPLATE,
      lastChecked: new Date().toISOString(),
      alertsSent: false,
    });
  } catch (error: any) {
    console.error('System monitor error:', error);
    return NextResponse.json({ error: 'Internal server error', message: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const auth = await assertSuperAdmin(supabase);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const body = await request.json();
    const { action } = body;

    if (action === 'create-health-template') {
      const result = await createHealthAlertTemplate(auth.userProfile?.id);
      const healthAlertTemplate = await getHealthAlertTemplateStatus();
      return NextResponse.json({
        success: true,
        ...result,
        healthAlertTemplate,
      });
    }

    if (action === 'sync-health-template') {
      const result = await syncHealthAlertTemplate(auth.userProfile?.id);
      const healthAlertTemplate = await getHealthAlertTemplateStatus();
      return NextResponse.json({
        success: true,
        ...result,
        healthAlertTemplate,
      });
    }

    if (action === 'test-alert') {
      const targetNumbers = body.phoneNumber 
        ? [body.phoneNumber] 
        : ADMIN_WHATSAPP_NUMBERS;
      
      if (targetNumbers.length === 0) {
        return NextResponse.json({ error: 'No WhatsApp numbers configured. Set SYSTEM_ALERT_WHATSAPP_NUMBERS env variable or provide phoneNumber in request.' }, { status: 400 });
      }

      const templateStatus = await getHealthAlertTemplateStatus();
      const timestamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
      const useTemplate = Boolean(body.useTemplate) && templateStatus.canSendTemplate;
      const checks = await runSystemMonitorChecks();
      const downServices = checks.filter((c) => c.status === 'down');
      const degradedServices = checks.filter((c) => c.status === 'degraded');
      const healthyServices = checks.filter((c) => c.status === 'healthy');
      const summary = {
        timestamp,
        total: checks.length,
        healthy: healthyServices.length,
        degraded: degradedServices.length,
        down: downServices.length,
        services: checks.map((service) => ({
          name: service.name,
          status: service.status,
          message: service.message,
        })),
        downServices: downServices.map((service) => ({ name: service.name, message: service.message })),
        degradedServices: degradedServices.map((service) => ({ name: service.name })),
      };
      
      const results = [];
      for (const number of targetNumbers) {
        const result = await sendHealthAlertMessage(number.trim(), summary, {
          test: true,
          // Until v2 template is approved, send full lined report as plain text
          forceText: !useTemplate,
        });
        results.push({ number: number.trim(), deliveryMode: useTemplate ? 'template' : 'text', ...result });
      }
      const allSuccess = results.every(r => r.success);
      return NextResponse.json({ 
        success: allSuccess, 
        results,
        deliveryMode: useTemplate ? 'template' : 'text',
        templateStatus,
        message: allSuccess
          ? useTemplate
            ? 'Template alert sent successfully'
            : 'Text alert sent successfully (requires 24-hour WhatsApp window unless template is approved)'
          : 'Some messages failed - check results for details',
      });
    }

    if (action === 'wake-db') {
      const { client, configError } = getAdminClient();
      if (!client) {
        return NextResponse.json({ error: `Cannot wake DB: ${configError}` }, { status: 400 });
      }
      try {
        await client.from('roles').select('id').limit(1);
        return NextResponse.json({ success: true, message: 'Database pinged successfully. It should wake up shortly.' });
      } catch (e: any) {
        return NextResponse.json({ error: `Wake DB failed: ${e.message}` }, { status: 500 });
      }
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error: any) {
    console.error('System monitor POST error:', error);
    const message = String(error?.message || 'Internal server error');
    return NextResponse.json({ error: message, message }, { status: 500 });
  }
}
