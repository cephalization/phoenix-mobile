import { useQueryClient } from '@tanstack/react-query';
import { CameraView, PermissionStatus, useCameraPermissions } from 'expo-camera';
import { router, useLocalSearchParams } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MotionPressable } from '@/components/motion-pressable';
import { AppFonts, Fonts, Type, useAppColors } from '@/constants/theme';
import { PhoenixAuthError } from '@/features/auth/oauth';
import {
  awaitQrApproval,
  claimQrSignIn,
  isInsecureScan,
  parseQrSignInUrl,
  type QrSignInClaim,
} from '@/features/auth/qr';
import { revokeAndDeleteCredentials } from '@/features/auth/session';
import { useContentColumnStyle } from '@/features/duo/layout';
import { phoenixQueryKeys } from '@/hooks/use-phoenix-data';
import { haptics } from '@/lib/haptics';
import { isJsonString } from '@/lib/json';
import { createPhoenixClient } from '@/lib/phoenix';
import { useInstanceStore } from '@/store/instances';
import type { PhoenixInstance } from '@/types/instance';

type Phase =
  | { step: 'scanning'; error: string | null }
  | { step: 'connecting'; host: string }
  | { step: 'confirming'; claim: QrSignInClaim }
  | { step: 'done' };

/**
 * `instanceId` renews that connection's sign-in and accepts only its server's
 * code. `scanned` stands in for the camera in development builds, where a
 * simulator has none.
 */
type ScanParams = { instanceId?: string; scanned?: string };

const WHERE_TO_FIND_IT =
  'On your computer, open Phoenix and choose Profile, then Account, then Show QR code.';

export default function ScanSignInScreen() {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const column = useContentColumnStyle(20);
  const queryClient = useQueryClient();
  const reduceMotion = useReducedMotion();
  const params = useLocalSearchParams<ScanParams>();
  const [permission, requestPermission] = useCameraPermissions();
  const [phase, setPhase] = useState<Phase>({ step: 'scanning', error: null });
  const instances = useInstanceStore((state) => state.instances);
  const addInstance = useInstanceStore((state) => state.addInstance);

  const target = isJsonString(params.instanceId)
    ? instances.find((item) => item.id === params.instanceId)
    : undefined;

  const busy = useRef(false);
  /** Codes already tried: each works once, and the camera reports one many times. */
  const tried = useRef(new Set<string>());
  const cancel = useRef(new AbortController());

  useEffect(() => {
    const controller = cancel.current;

    return () => controller.abort();
  }, []);

  const undetermined = permission?.status === PermissionStatus.UNDETERMINED;

  useEffect(() => {
    if (undetermined) void requestPermission();
  }, [requestPermission, undetermined]);

  const fail = (message: string) => {
    haptics.error();
    setPhase({ step: 'scanning', error: message });
  };

  const signIn = async (value: string) => {
    if (busy.current || tried.current.has(value)) return;
    tried.current.add(value);
    const scan = parseQrSignInUrl(value);

    if (!scan) {
      fail('That is not a Phoenix sign-in code.');

      return;
    }

    const host = new URL(scan.baseUrl).host;

    if (target && target.baseUrl !== scan.baseUrl) {
      fail(`That code is for ${host}. Scan one shown by ${new URL(target.baseUrl).host}.`);

      return;
    }

    const existing = target ?? instances.find((item) => item.baseUrl === scan.baseUrl);

    const insecureAllowed =
      existing?.auth.type === 'oauth2' && existing.auth.allowInsecureTransport;

    busy.current = true;

    try {
      if (isInsecureScan(scan) && !insecureAllowed && !(await confirmInsecure(host))) {
        setPhase({ step: 'scanning', error: null });

        return;
      }

      setPhase({ step: 'connecting', host });

      const claim = await claimQrSignIn(scan, {
        allowInsecureTransport: isInsecureScan(scan),
        existing,
      });

      haptics.selection();
      setPhase({ step: 'confirming', claim });
      const instance = await awaitQrApproval(claim, cancel.current.signal);
      await verifySignedIn(instance);

      const replacedIds = instances
        .filter((item) => item.baseUrl === instance.baseUrl && item.id !== instance.id)
        .map((item) => item.id);

      await addInstance(instance);

      for (const id of replacedIds)
        queryClient.removeQueries({ queryKey: phoenixQueryKeys.instance(id) });
      await queryClient.invalidateQueries({ queryKey: phoenixQueryKeys.instance(instance.id) });
      haptics.success();
      setPhase({ step: 'done' });

      if (!reduceMotion) await new Promise((resolve) => setTimeout(resolve, 480));
      useInstanceStore.getState().setActiveInstanceId(instance.id);
      router.dismissTo('/');
    } catch (error) {
      if (error instanceof PhoenixAuthError && error.code === 'cancelled') return;
      fail(error instanceof Error && error.message ? error.message : 'Phoenix sign-in failed.');
    } finally {
      busy.current = false;
    }
  };

  const simulated = __DEV__ && isJsonString(params.scanned) ? params.scanned : null;

  const scanSimulated = useEffectEvent((value: string) => void signIn(value));

  useEffect(() => {
    // Deferred like a camera reading, which arrives after the screen mounts.
    const timer = simulated ? setTimeout(() => scanSimulated(simulated), 0) : undefined;

    return () => clearTimeout(timer);
  }, [simulated]);

  return (
    <ScrollView
      contentContainerStyle={styles.scrollContent}
      contentInsetAdjustmentBehavior="automatic"
      style={[styles.screen, { backgroundColor: colors.background }]}
    >
      <View style={[styles.content, column, { paddingBottom: 24 + insets.bottom }]}>
        {phase.step === 'scanning' ? (
          <>
            <View
              style={[
                styles.viewfinder,
                { backgroundColor: colors.backgroundElement, borderColor: colors.border },
              ]}
            >
              {permission?.granted ? (
                <CameraView
                  barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                  facing="back"
                  onBarcodeScanned={({ data }) => void signIn(data)}
                  style={StyleSheet.absoluteFill}
                />
              ) : permission && !undetermined ? (
                <View style={styles.centered}>
                  <SymbolView
                    name={{ android: 'no_photography', ios: 'camera.fill' }}
                    size={28}
                    tintColor={colors.textTertiary}
                  />
                  <Text style={[Type.subhead, styles.center, { color: colors.textSecondary }]}>
                    Phoenix Mobile needs the camera to scan a sign-in code.
                  </Text>
                  <MotionPressable
                    accessibilityRole="button"
                    haptic="light"
                    onPress={() =>
                      void (permission.canAskAgain ? requestPermission() : Linking.openSettings())
                    }
                    style={[styles.button, { backgroundColor: colors.accent }]}
                  >
                    <Text style={[styles.buttonLabel, { color: colors.accentForeground }]}>
                      {permission.canAskAgain ? 'Allow camera' : 'Open Settings'}
                    </Text>
                  </MotionPressable>
                </View>
              ) : null}
            </View>
            {phase.error ? (
              <Text
                accessibilityRole="alert"
                style={[Type.subhead, styles.center, { color: colors.danger }]}
              >
                {phase.error}
              </Text>
            ) : null}
            <Text style={[Type.headline, styles.center, { color: colors.text }]}>
              {target ? `Scan a code from ${target.name} to sign in again.` : WHERE_TO_FIND_IT}
            </Text>
            <Text style={[Type.subhead, styles.center, { color: colors.textSecondary }]}>
              {target
                ? WHERE_TO_FIND_IT
                : 'Scanning adds the server and signs you in. A server without sign-in is added by its address.'}
            </Text>
          </>
        ) : phase.step === 'connecting' ? (
          <View style={styles.status}>
            <ActivityIndicator color={colors.textSecondary} />
            <Text style={[Type.headline, styles.center, { color: colors.text }]}>
              Connecting to {phase.host}
            </Text>
          </View>
        ) : phase.step === 'confirming' ? (
          <View style={styles.status}>
            <Text style={[Type.label, { color: colors.textSecondary }]}>Confirmation number</Text>
            <Text
              accessibilityLabel={`Confirmation number ${phase.claim.confirmationCode.split('').join(' ')}`}
              selectable
              style={[styles.number, { color: colors.text }]}
            >
              {phase.claim.confirmationCode}
            </Text>
            <Text style={[Type.headline, styles.center, { color: colors.text }]}>
              Enter this number in Phoenix on your computer, then choose Approve sign-in.
            </Text>
            <Text style={[Type.mono, styles.center, { color: colors.textSecondary }]}>
              {new URL(phase.claim.instance.baseUrl).host}
            </Text>
            <View style={styles.waiting}>
              <ActivityIndicator color={colors.textSecondary} size="small" />
              <Text style={[Type.subhead, { color: colors.textSecondary }]}>
                Waiting for approval
              </Text>
            </View>
          </View>
        ) : (
          <View style={styles.status}>
            <SymbolView
              name={{ android: 'check_circle', ios: 'checkmark.circle.fill' }}
              size={34}
              tintColor={colors.text}
            />
            <Text style={[Type.headline, styles.center, { color: colors.text }]}>Signed in</Text>
          </View>
        )}
      </View>
    </ScrollView>
  );
}

/** HTTP is a choice the user makes each time a new server asks for it. */
function confirmInsecure(host: string): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      'Sign in over HTTP?',
      `${host} does not use HTTPS, so sign-in tokens can be intercepted on the network. Continue only on a network you trust.`,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Sign in', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

async function verifySignedIn(instance: PhoenixInstance): Promise<void> {
  try {
    const viewer = await (await createPhoenixClient(instance)).GET('/v1/user');

    if (!viewer.data || viewer.data.data.auth_method === 'ANONYMOUS') {
      throw new Error('Phoenix did not return a signed-in user after the QR code sign-in.');
    }
  } catch (error) {
    await revokeAndDeleteCredentials(instance).catch(() => undefined);
    throw error;
  }
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  scrollContent: { flexGrow: 1 },
  content: { alignSelf: 'center', gap: 14, paddingTop: 16, width: '100%' },
  viewfinder: {
    alignSelf: 'center',
    aspectRatio: 1,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 300,
    overflow: 'hidden',
    width: '100%',
  },
  centered: { alignItems: 'center', flex: 1, gap: 12, justifyContent: 'center', padding: 20 },
  center: { textAlign: 'center' },
  button: {
    alignItems: 'center',
    borderRadius: 24,
    justifyContent: 'center',
    minHeight: 48,
    paddingHorizontal: 22,
  },
  buttonLabel: { fontFamily: AppFonts.semibold, fontSize: 15 },
  status: { alignItems: 'center', gap: 12, paddingTop: 28 },
  number: { fontFamily: Fonts.mono, fontSize: 72, letterSpacing: 8, lineHeight: 84 },
  waiting: { alignItems: 'center', flexDirection: 'row', gap: 8, paddingTop: 8 },
});
