import React, { useState, useEffect, useCallback, useRef } from 'react';
import { startPhoneRecordingAutoSync } from './src/lib/callRecordingSync';
import {
  AppState,
  Linking,
  Platform,
  Text as RNText,
  TextInput as RNTextInput,
  View,
} from 'react-native';

const TextInputWithDefaults = RNTextInput as typeof RNTextInput & {
  defaultProps?: Partial<React.ComponentProps<typeof RNTextInput>>;
};
TextInputWithDefaults.defaultProps = {
  ...TextInputWithDefaults.defaultProps,
  autoCorrect: false,
  spellCheck: false,
};

if (Platform.OS === 'ios') {
  try {
    const oldRender = (RNText as any).render;
    if (typeof oldRender === 'function') {
      const bumpFontSize = (style: any): any => {
        if (!style) return style;
        if (Array.isArray(style)) return style.map(bumpFontSize);
        if (typeof style === 'object' && typeof style.fontSize === 'number') {
          return { ...style, fontSize: style.fontSize + 2 };
        }
        return style;
      };
      (RNText as any).render = function (...args: any[]) {
        const origin = oldRender.apply(this, args);
        if (!origin || !React.isValidElement(origin)) return origin;
        return React.cloneElement(origin, {
          style: bumpFontSize((origin as any).props?.style),
        } as any);
      };
    }
  } catch (_e) {
    // If the Text internals change across RN versions, skip the font bump rather than crash.
  }
}
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NavigationContainer, NavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import LoginScreen from './src/screens/LoginScreen';
import PublicBookServiceNowScreen from './src/screens/PublicBookServiceNowScreen';
import PublicHomeScreen from './src/screens/PublicHomeScreen';
import AIBookingScreen from './src/screens/AIBookingScreen';
import PublicServicePackagesScreen from './src/screens/PublicServicePackagesScreen';
import PublicWorkshopLocatorScreen from './src/screens/PublicWorkshopLocatorScreen';
import RoadsideAssistanceScreen from './src/screens/RoadsideAssistanceScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import SmartToolWebScreen from './src/screens/smartTools/SmartToolWebScreen';
import CarHealthCheckScreen from './src/screens/smartTools/CarHealthCheckScreen';
import FuelCostCalculatorScreen from './src/screens/smartTools/FuelCostCalculatorScreen';
import AuthorisedPricingScreen from './src/screens/smartTools/AuthorisedPricingScreen';
import ResaleValueScreen from './src/screens/smartTools/ResaleValueScreen';
import CarQuizGameScreen from './src/screens/smartTools/CarQuizGameScreen';
import CarPartsPriceScreen from './src/screens/smartTools/CarPartsPriceScreen';
import CustomerRegistrationScreen from './src/screens/dashboard/customer/CustomerRegistrationScreen';
import CustomerOtpLoginScreen from './src/screens/CustomerOtpLoginScreen';
import CustomerWelcomeScreen from './src/screens/CustomerWelcomeScreen';
import AsyncStorage from '@react-native-async-storage/async-storage';
import VideoSplashScreen from './src/screens/VideoSplashScreen';
import CarLoading from './src/components/CarLoading';
import DashboardNavigator from './src/navigation/DashboardNavigator';
import { AuthProvider } from './src/context/AuthContext';
import { AppFooterProvider } from './src/context/AppFooterContext';
import { NotificationProvider } from './src/context/NotificationContext';
import { getSupabaseAccessToken, rememberAccessToken, supabase, withTimeout, clearAccessToken } from './src/lib/supabase';
import { ENV } from './src/config/environment';
import { getCustomerSessionToken } from './src/lib/customerSession';
import { storeReferralCode, checkPlayStoreReferrer } from './src/lib/referralDeepLink';
import { performCustomerLogout } from './src/lib/customerLogout';
import { GpsStampHost } from './src/lib/gpsPhotoStamp';
import { preloadWalletRules } from './src/lib/wallet';
import { preloadMembershipTerms } from './src/lib/membershipTerms';
import { preloadPublicFaqs } from './src/lib/publicFaqs';
import {
  registerCustomerFcmPushToken,
  setupFcmNotificationHandlers,
  subscribeToFcmTokenRefresh,
} from './src/services/pushNotifications';
import { checkForceUpdate, dismissSoftUpdate, type ForceUpdateResult } from './src/lib/forceUpdate';
import SoftUpdateModal from './src/components/SoftUpdateModal';
import ForceUpdateModal from './src/components/ForceUpdateModal';
import ServiceReviewPrompt from './src/components/ServiceReviewPrompt';
import { notifyAppSessionIncompleteOnServer } from './src/lib/whatsappAutomationClient';
import { initializeClarity } from './src/lib/clarity';
import { preloadMobileAuthConfig } from './src/lib/mobileAuthConfig';
import { initializeFirebaseAnalytics, refreshFirebaseAnalyticsEnabled } from './src/lib/firebaseAnalytics';
import { trackScreen, trackEvent, setUserId } from './src/lib/trackEvent';
import { reportForegroundWorkshopProximity, startWorkshopGeofencing } from './src/lib/workshopGeofencing';
import { hasBackgroundLocationConsent } from './src/lib/backgroundLocationConsent';
import { apiFetch } from './src/lib/api';
import { getAppVariant, resolveRoleAccess } from './src/config/appVariant';
import { setPartnerPreview, setPartnerPreviewExit } from './src/lib/partnerPreview';
import WrongAppScreen from './src/screens/WrongAppScreen';

const Stack = createNativeStackNavigator();

/** Safety only. The customer logo-reveal video (~4.8s) ends the splash; this stops a stuck one. */
const SPLASH_MAX_MS = 9000;
const CUSTOMER_SPLASH_VIDEO = require('./assets/customer-splash.mp4');
/** Matches the video's own edge colour, so the bands above/below the fitted video blend in. */
const CUSTOMER_SPLASH_BG = '#0B3891';
/** Splash jingle at 30% so it is not loud on launch. */
const CUSTOMER_SPLASH_VOLUME = 0.3;
const PARTNER_SPLASH_VIDEO = require('./assets/partner-splash.mp4');
const PARTNER_SPLASH_BG = '#021E6F';
/** Safety only. Login waits until the partner video ends; this stops a stuck splash. */
const PARTNER_SPLASH_MAX_MS = 20000;
/** Partner app: the splash video plays only on the first open of each day. */
const PARTNER_SPLASH_DAY_KEY = 'myfng.partner.splashShownDay';

function localDayKey(d = new Date()): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function AppContent() {
  const navigationRef = useRef<NavigationContainerRef<any>>(null);
  const partnerBuild = getAppVariant() === 'partner';
  const [showSplash, setShowSplash] = useState(true);
  // Partner: null while we check whether today's splash already played.
  const [splashToday, setSplashToday] = useState<boolean | null>(partnerBuild ? null : true);
  const [authReady, setAuthReady] = useState(false);
  const [updateCheckDone, setUpdateCheckDone] = useState(__DEV__);
  const [forceUpdate, setForceUpdate] = useState<ForceUpdateResult | null>(null);
  const [softUpdate, setSoftUpdate] = useState<ForceUpdateResult | null>(null);
  const [softUpdateVisible, setSoftUpdateVisible] = useState(false);
  const [user, setUser] = useState<any>(null);
  const [userProfile, setUserProfile] = useState<any>(null);
  const [loginScreenKey, setLoginScreenKey] = useState(0);
  // Customer just logged in with OTP: open the "Engine on!" welcome first.
  const [customerWelcomePending, setCustomerWelcomePending] = useState(false);

  useEffect(() => {
    setPartnerPreviewExit(() => {
      setPartnerPreview(false);
      setUser(null);
      setUserProfile(null);
    });
    return () => setPartnerPreviewExit(null);
  }, []);
  const isCustomerSessionUser =
    user?.type === 'customer_session' && userProfile?.role?.role_code === 'CUSTOMER';
  const isLoggedInConsumer =
    Boolean(user && userProfile) &&
    (isCustomerSessionUser || userProfile?.role?.role_code === 'CUSTOMER');
  const appSessionStartedAtRef = useRef<number | null>(null);

  // After OTP login the customer stack remounts but React Navigation keeps the old route
  // (PublicHome), so initialRouteName alone is ignored. Jump to the welcome screen explicitly.
  useEffect(() => {
    if (!customerWelcomePending || !isCustomerSessionUser) return;
    const t = setTimeout(() => {
      navigationRef.current?.reset({ index: 0, routes: [{ name: 'CustomerWelcome' }] });
    }, 50);
    return () => clearTimeout(t);
  }, [customerWelcomePending, isCustomerSessionUser]);

  const handleSplashComplete = useCallback(() => {
    setShowSplash(false);
  }, []);

  useEffect(() => {
    if (!partnerBuild) return;
    let done = false;
    const today = localDayKey();
    const finish = (show: boolean) => {
      if (done) return;
      done = true;
      setSplashToday(show);
      if (!show) setShowSplash(false);
    };
    // Never hang on storage: fall back to playing the splash.
    const { hasPendingOpenCrmLead } = require('./src/components/telecaller/IncomingCallLeadOverlay');
    if (hasPendingOpenCrmLead()) {
      // Opened by a web Call: go to the lead. Today's splash can play on the next open.
      finish(false);
      return;
    }
    const guard = setTimeout(() => finish(true), 800);
    AsyncStorage.getItem(PARTNER_SPLASH_DAY_KEY)
      .then((last) => {
        if (last === today) return finish(false);
        void AsyncStorage.setItem(PARTNER_SPLASH_DAY_KEY, today).catch(() => undefined);
        finish(true);
      })
      .catch(() => finish(true));
    return () => clearTimeout(guard);
  }, [partnerBuild]);

  useEffect(() => {
    const capTimer = setTimeout(() => {
      setShowSplash(false);
    }, partnerBuild ? PARTNER_SPLASH_MAX_MS : SPLASH_MAX_MS);
    return () => clearTimeout(capTimer);
  }, [partnerBuild]);

  const syncCustomerPushToken = async (source = 'app') => {
    try {
      const sessionToken = await getCustomerSessionToken();
      if (!sessionToken) {
        if (__DEV__) console.warn('[push] skip sync — no session', source);
        return;
      }

      const result = await registerCustomerFcmPushToken(ENV.API_URL, sessionToken);
      if (!result.ok) {
        console.warn('[push] customer token sync failed:', source, result);
      } else {
        console.warn('[push] customer token registered:', source, result.token.slice(0, 12));
      }
    } catch (error) {
      console.warn('[push] customer token sync error:', source, error);
    }
  };

  useEffect(() => {
    initializeClarity();
    void preloadMobileAuthConfig().then(() => initializeFirebaseAnalytics());
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return;
      void preloadMobileAuthConfig().then(() => refreshFirebaseAnalyticsEnabled());
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const handlePushNotificationOpen = (remoteMessage: { data?: Record<string, string> }) => {
      const data = remoteMessage?.data || {};
      const type = String(data.type || '');
      const kind = String(data.kind || '');
      const leadId = String(data.lead_id || '').trim();
      const nav = navigationRef.current;

      if (kind === 'SIM_DIAL') {
        const { handleSimDialPush } = require('./src/lib/simDial');
        // Partner: a web Call must reach its lead, not wait behind today's splash video.
        if (getAppVariant() === 'partner') setShowSplash(false);
        void handleSimDialPush(data);
        return;
      }

      if (leadId && kind === 'CALLER_ID') {
        const { requestOpenCrmLead, emitCallerIdCard } =
          require('./src/components/telecaller/IncomingCallLeadOverlay');
        emitCallerIdCard({
          leadId,
          leadNumber: String(data.lead_number || ''),
          customerName: String(data.customer_name || ''),
          direction: String(data.direction || ''),
          sessionId: String(data.session_id || ''),
        });
        requestOpenCrmLead(leadId);
        return;
      }

      if (type === 'LEAD_ASSIGNED') {
        if (!nav?.isReady?.()) return;
        const manual = data.manual === '1' || kind === 'BULK_LEAD_ASSIGN';
        const count = Number(data.count || 0);
        if (manual && leadId && count <= 1) {
          try {
            nav.navigate('TelecallerLeadDetail', { leadId });
            return;
          } catch {
            /* fallthrough */
          }
        }
        if (manual || count > 1) {
          try {
            nav.navigate('TelecallerDashboard');
            return;
          } catch {
            /* fallthrough */
          }
        }
        if (leadId) {
          try {
            nav.navigate('TelecallerLeadDetail', { leadId });
            return;
          } catch {
            /* fallthrough */
          }
        }
      }

      if (!nav?.isReady?.()) return;

      if (type === 'REFERRAL_MILESTONE' || type === 'REFERRAL_UPDATE') {
        nav.navigate('Settings', { subPage: 'Refer & Rise' });
        return;
      }
      if (type === 'WALLET_CREDIT' || type === 'WALLET_UPDATE') {
        nav.navigate('Settings', { subPage: 'FNG Wallet' });
      }
    };

    const unsubscribeHandlers = setupFcmNotificationHandlers(handlePushNotificationOpen);
    const unsubscribeTokenRefresh = subscribeToFcmTokenRefresh(() => {
      void syncCustomerPushToken();
    });
    return () => {
      unsubscribeHandlers();
      unsubscribeTokenRefresh();
    };
  }, []);

  useEffect(() => {
    return startPhoneRecordingAutoSync();
  }, []);

  useEffect(() => {
    if (!isCustomerSessionUser) return;
    void syncCustomerPushToken();
  }, [isCustomerSessionUser, user?.id]);

  useEffect(() => {
    if (!isCustomerSessionUser) return;

    void (async () => {
      try {
        const pref = await apiFetch<{ enabled?: boolean }>('/api/customer/workshop-proximity/preferences');
        if (pref?.enabled && (await hasBackgroundLocationConsent())) {
          // Never prompt BACKGROUND_LOCATION on launch — only resume after in-app consent.
          await startWorkshopGeofencing({ requestPermissions: false });
        }
        await reportForegroundWorkshopProximity();
      } catch {
        // non-blocking
      }
    })();

    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void reportForegroundWorkshopProximity();
      }
    });
    return () => subscription.remove();
  }, [isCustomerSessionUser, user?.id]);

  // Deep link handling — capture referral code from myfng.in/refer/CODE
  useEffect(() => {
    // Check Play Store install referrer (Android)
    void checkPlayStoreReferrer();

    const handleDeepLink = (event: { url: string }) => {
      const url = event.url;
      const leadMatch = url.match(/crm\/lead\/([0-9a-fA-F-]{8,})/);
      if (leadMatch?.[1]) {
        const { requestOpenCrmLead } = require('./src/components/telecaller/IncomingCallLeadOverlay');
        requestOpenCrmLead(leadMatch[1]);
      }
      // Match https://myfng.in/refer/CODE, com.myfng.app://refer/CODE, myfng://refer/CODE, ?code=
      const pathMatch = url.match(/\/refer\/([A-Za-z0-9]+)/i);
      const queryMatch = url.match(/[?&]code=([^&]+)/i);
      const code = pathMatch?.[1] || queryMatch?.[1];
      if (code) {
        void storeReferralCode(decodeURIComponent(code));
      }
    };

    const subscription = Linking.addEventListener('url', handleDeepLink);

    Linking.getInitialURL().then((url) => {
      if (url) handleDeepLink({ url });
    });

    return () => { subscription.remove(); };
  }, []);

  const runForceUpdateCheck = useCallback(async () => {
    if (__DEV__) {
      setForceUpdate(null);
      setSoftUpdate(null);
      setUpdateCheckDone(true);
      return;
    }

    const result = await checkForceUpdate();
    if (result.required) {
      setForceUpdate(result);
      setSoftUpdate(null);
    } else if (result.softAvailable) {
      setForceUpdate(null);
      setSoftUpdate(result);
    } else {
      setForceUpdate(null);
      setSoftUpdate(null);
    }
    setUpdateCheckDone(true);
  }, []);

  useEffect(() => {
    void runForceUpdateCheck();
  }, [runForceUpdateCheck]);

  // Delay soft-update modal so it never stacks with splash / welcome / home popups
  // (stacked RN Modals can leave an invisible touch blocker — swipe/scroll dies).
  useEffect(() => {
    if (!softUpdate?.softAvailable || showSplash || !authReady) {
      setSoftUpdateVisible(false);
      return;
    }
    const timer = setTimeout(() => setSoftUpdateVisible(true), 3500);
    return () => clearTimeout(timer);
  }, [softUpdate?.softAvailable, showSplash, authReady]);

  useEffect(() => {
    if (__DEV__) return;

    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        trackEvent('app_foregrounded');
        void runForceUpdateCheck();
        if (isCustomerSessionUser) {
          void syncCustomerPushToken();
        }
        if (isLoggedInConsumer && authReady && !showSplash) {
          appSessionStartedAtRef.current = Date.now();
        }
        return;
      }

      if (nextState === 'background' || nextState === 'inactive') {
        const startedAt = appSessionStartedAtRef.current;
        appSessionStartedAtRef.current = null;
        if (!startedAt || !isLoggedInConsumer) return;
        const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        if (durationSec <= 10) {
          void notifyAppSessionIncompleteOnServer(durationSec);
        }
      }
    });

    return () => {
      subscription.remove();
    };
  }, [runForceUpdateCheck, isCustomerSessionUser, isLoggedInConsumer, authReady, showSplash]);

  useEffect(() => {
    void preloadWalletRules(ENV.API_URL);
    void preloadMembershipTerms(ENV.API_URL);
    void preloadPublicFaqs();
    checkUser();

    // Listen for auth changes. Never await supabase inside this callback (deadlock).
    // TOKEN_REFRESHED after idle must not wipe user — that remounts CRM and loses unsaved lead edits.
    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      setTimeout(() => {
        if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
          if (session?.access_token) rememberAccessToken(session.access_token);
          return;
        }
        if (event === 'SIGNED_OUT') {
          setPartnerPreview(false);
          clearAccessToken();
          void (async () => {
            try {
              const hasCustomerSession = await fetchCustomerSessionProfile();
              if (!hasCustomerSession) {
                setUser(null);
                setUserProfile(null);
              }
            } catch {
              setUser(null);
              setUserProfile(null);
            }
          })();
          return;
        }
        if (session?.user) {
          rememberAccessToken(session.access_token);
          setUser((prev: any) => (prev?.id === session.user.id ? prev : session.user));
          void fetchUserProfile(session.user.id);
        }
      }, 0);
    });

    return () => {
      authListener?.subscription?.unsubscribe();
    };
  }, []);

  const checkUser = async () => {
    try {
      try {
        const { data: { session } } = await withTimeout(supabase.auth.getSession(), 4000, 'Session');
        if (session?.user) {
          rememberAccessToken(session.access_token);
          setUser(session.user);
          void fetchUserProfile(session.user.id);
          return;
        }
      } catch {
        /* refresh and retry once */
      }

      const token = await getSupabaseAccessToken(4000, true);
      if (token) {
        const { data: { session } } = await withTimeout(supabase.auth.getSession(), 3000, 'Session').catch(
          () => ({ data: { session: null as any } }),
        );
        if (session?.user) {
          rememberAccessToken(session.access_token);
          setUser(session.user);
          void fetchUserProfile(session.user.id);
          return;
        }
      }

      await fetchCustomerSessionProfile();
    } catch (error) {
      if (__DEV__) console.error('Error checking user:', error);
    } finally {
      setAuthReady(true);
    }
  };

  const fetchUserProfile = async (userId: string) => {
    try {
      // ✅ FIX: Fetch profile with correct role join (like web)
      const { data, error } = await supabase
        .from('users_login')
        .select(`
          *,
          role:roles!role_id(role_code, role_name)
        `)
        .eq('id', userId)
        .single();

      if (error) throw error;
      
      if (__DEV__) {
        console.log('User profile fetched:', data?.id);
        console.log('Role code:', data?.role?.role_code);
      }
      
      setUserProfile(data);
      setUser((prev: any) => {
        if (prev?.id === userId) return prev;
        return { id: userId };
      });
    } catch (error) {
      if (__DEV__) console.error('Error fetching profile:', error);
    }
  };

  const fetchCustomerSessionProfile = async (): Promise<boolean> => {
    try {
      const customerToken = await getCustomerSessionToken();
      if (!customerToken) return false;
      const res = await fetch(`${ENV.API_URL}/api/customer/auth/me`, {
        headers: {
          'x-customer-session': customerToken,
        },
      });
      if (!res.ok) return false;
      const json = await res.json().catch(() => ({}));
      const customer = json?.customer;
      if (!customer?.id) return false;
      setUser({ id: customer.id, type: 'customer_session' });
      setUserProfile({
        id: customer.id,
        full_name: customer.full_name || 'Customer',
        email: customer.email || null,
        phone: customer.phone || null,
        role: {
          role_code: 'CUSTOMER',
          role_name: 'Customer',
        },
      });
      void syncCustomerPushToken();
      return true;
    } catch (_e) {
      return false;
    }
  };

  const handleLoginSuccess = (user: any, profile: any) => {
    setPartnerPreview(false);
    trackEvent('login_success', { role: profile?.role?.role_code || 'unknown' });
    setUserId(user?.id || null);
    setUser(user);
    setUserProfile(profile);
    if (user?.type === 'customer_session' || profile?.role?.role_code === 'CUSTOMER') {
      void syncCustomerPushToken();
      if (user?.type === 'customer_session') setCustomerWelcomePending(true);
    }
  };

  const handlePartnerSkip = () => {
    setPartnerPreview(true);
    setUser({ id: 'partner-preview', type: 'partner_preview' });
    setUserProfile({
      id: 'partner-preview',
      full_name: 'Manager',
      email: null,
      role: { role_code: 'LEAD_MANAGER', role_name: 'Lead Manager' },
      preview: true,
    });
  };

  const handleLogout = async () => {
    setPartnerPreview(false);
    trackEvent('logout_tapped');
    setUserId(null);
    try {
      await performCustomerLogout(ENV.API_URL);
      setUser(null);
      setUserProfile(null);
      setLoginScreenKey((key) => key + 1);
    } catch (error) {
      if (__DEV__) console.error('Error logging out:', error);
    }
  };

  // Animated splash only — do not keep the full splash UI while auth/update finish.
  if (showSplash) {
    if (partnerBuild) {
      if (splashToday === null) {
        // Checking today's splash (a few ms): plain brand blue, no flash of the video.
        return <View style={{ flex: 1, backgroundColor: '#021E6F' }} />;
      }
      return <VideoSplashScreen video={PARTNER_SPLASH_VIDEO} background={PARTNER_SPLASH_BG} onComplete={handleSplashComplete} />;
    }
    return <VideoSplashScreen video={CUSTOMER_SPLASH_VIDEO} background={CUSTOMER_SPLASH_BG} volume={CUSTOMER_SPLASH_VOLUME} fit="contain" onComplete={handleSplashComplete} />;
  }

  if (!authReady) {
    return (
      <View style={{ flex: 1, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}>
        <CarLoading size="compact" label="Loading MyFNG..." />
      </View>
    );
  }

  if (forceUpdate?.required) {
    trackEvent('force_update_shown', { min_version: forceUpdate.minVersion || '' });
    return (
      <ForceUpdateModal
        visible
        message={forceUpdate.message || ''}
        storeUrl={forceUpdate.storeUrl || ''}
        latestVersion={forceUpdate.latestVersion || forceUpdate.minVersion}
      />
    );
  }

  const isLoggedIn = Boolean(user && userProfile);
  const roleCode = userProfile?.role?.role_code;
  const roleAccess = isLoggedIn ? resolveRoleAccess(roleCode) : null;
  if (isLoggedIn && roleAccess && roleAccess.kind !== 'allowed') {
    return (
      <WrongAppScreen
        access={roleAccess.kind}
        roleName={userProfile?.role?.role_name}
        onLogout={() => {
          void handleLogout();
        }}
      />
    );
  }

  const isPartnerApp = getAppVariant() === 'partner';
  const isConsumerCustomer = isCustomerSessionUser || roleCode === 'CUSTOMER';
  const initialRoute = isLoggedIn
    ? isConsumerCustomer
      ? customerWelcomePending
        ? 'CustomerWelcome'
        : 'PublicHome'
      : 'Dashboard'
    : 'Login';

  const onNavigationStateChange = () => {
    const route = navigationRef.current?.getCurrentRoute();
    if (route?.name) {
      trackScreen(route.name);
    }
  };

  return (
    <>
      <NavigationContainer ref={navigationRef} onStateChange={onNavigationStateChange}>
        <Stack.Navigator
          key={
            isLoggedIn && !isCustomerSessionUser
              ? 'staff'
              : isCustomerSessionUser
                ? 'customer'
                : 'guest'
          }
          initialRouteName={initialRoute}
          screenOptions={{ headerShown: false }}
        >
          {!user || !userProfile || isCustomerSessionUser ? (
            isPartnerApp ? (
              <Stack.Screen name="Login">
                {(props) => (
                  <LoginScreen
                    key={`login-${loginScreenKey}`}
                    {...props}
                    onLoginSuccess={handleLoginSuccess}
                    onSkipPreview={handlePartnerSkip}
                  />
                )}
              </Stack.Screen>
            ) : (
            <>
              {/* Public Home (marketing + navigation hub) */}
              <Stack.Screen name="PublicHome" component={PublicHomeScreen} />
              {/* Website-style Book Service Now wizard (opened via CTA button) */}
              <Stack.Screen name="PublicBookServiceNow" component={PublicBookServiceNowScreen} />
              <Stack.Screen
                name="AIBooking"
                component={AIBookingScreen}
                options={{
                  presentation: 'fullScreenModal',
                  animation: 'slide_from_bottom',
                  headerShown: false,
                  contentStyle: { backgroundColor: '#071526' },
                }}
              />
              <Stack.Screen name="PublicServicePackages" component={PublicServicePackagesScreen} />
              <Stack.Screen name="PublicWorkshopLocator" component={PublicWorkshopLocatorScreen} />
              <Stack.Screen name="RoadsideAssistance" component={RoadsideAssistanceScreen} />
              <Stack.Screen name="SmartToolWeb" component={SmartToolWebScreen} />
              <Stack.Screen name="CarHealthCheck" component={CarHealthCheckScreen} />
              <Stack.Screen name="FuelCostCalculator" component={FuelCostCalculatorScreen} />
              <Stack.Screen name="AuthorisedPricing" component={AuthorisedPricingScreen} />
              <Stack.Screen name="ResaleValue" component={ResaleValueScreen} />
              <Stack.Screen name="CarQuizGame" component={CarQuizGameScreen} />
              <Stack.Screen name="CarPartsPrice" component={CarPartsPriceScreen} />
              <Stack.Screen name="Settings">
                {(props) => <SettingsScreen {...props} onCustomerLogout={handleLogout} />}
              </Stack.Screen>
            <Stack.Screen name="Login">
                {(props) => (
                  <LoginScreen
                    key={`login-${loginScreenKey}`}
                    {...props}
                    onLoginSuccess={handleLoginSuccess}
                  />
                )}
              </Stack.Screen>
              <Stack.Screen name="CustomerSignup" component={CustomerRegistrationScreen} />
              <Stack.Screen name="CustomerWelcome" options={{ gestureEnabled: false, animation: 'fade' }}>
                {(props) => (
                  <CustomerWelcomeScreen {...props} onDone={() => setCustomerWelcomePending(false)} />
                )}
              </Stack.Screen>
              <Stack.Screen name="CustomerOtpLogin" component={CustomerOtpLoginScreen} />
              {isCustomerSessionUser ? (
                <Stack.Screen name="Dashboard" options={{ gestureEnabled: false, animation: 'none' }}>
                  {(props) => (
                    <DashboardNavigator
                      {...props}
                      userProfile={userProfile}
                      onLogout={handleLogout}
                    />
                  )}
                </Stack.Screen>
              ) : null}
            </>
            )
          ) : (
            <>
              <Stack.Screen name="Dashboard" options={{ gestureEnabled: false, animation: 'none' }}>
                {(props) => (
                  <DashboardNavigator
                    {...props}
                    userProfile={userProfile}
                    onLogout={handleLogout}
                  />
                )}
              </Stack.Screen>
              <Stack.Screen
                name="AIBooking"
                component={AIBookingScreen}
                options={{
                  presentation: 'fullScreenModal',
                  animation: 'slide_from_bottom',
                  headerShown: false,
                  contentStyle: { backgroundColor: '#071526' },
                }}
              />
            </>
          )}
        </Stack.Navigator>
      </NavigationContainer>

      <ServiceReviewPrompt enabled={isCustomerSessionUser && !isPartnerApp} />
      <GpsStampHost />
      {softUpdate?.softAvailable && softUpdateVisible ? (
        <SoftUpdateModal
          visible
          message={softUpdate.message || ''}
          storeUrl={softUpdate.storeUrl || ''}
          latestVersion={softUpdate.latestVersion}
          onLater={() => {
            trackEvent('soft_update_dismissed', {
              latest_version: softUpdate.latestVersion || '',
            });
            void dismissSoftUpdate(softUpdate.latestVersion || '');
            setSoftUpdateVisible(false);
            setSoftUpdate(null);
          }}
        />
      ) : null}
    </>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <NotificationProvider>
          <AppFooterProvider>
            <AppContent />
          </AppFooterProvider>
        </NotificationProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
