import * as LocalAuthentication from 'expo-local-authentication';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import { unlockFailureMessage } from './model';

export type UnlockResult = { unlocked: true } | { unlocked: false; message: string | null };

/**
 * Asks the device to verify its owner: Face ID, Touch ID, or an Android
 * biometric, falling back to the device passcode so a failed sensor or a
 * changed face never locks anyone out of their own connection.
 */
export async function verifyDeviceOwner(promptMessage: string): Promise<UnlockResult> {
  const level = await LocalAuthentication.getEnrolledLevelAsync();

  if (level === LocalAuthentication.SecurityLevel.NONE) {
    return { unlocked: false, message: unlockFailureMessage('passcode_not_set') };
  }

  const result = await LocalAuthentication.authenticateAsync({ promptMessage });

  if (result.success) return { unlocked: true };

  return { unlocked: false, message: unlockFailureMessage(result.error) };
}

/** What the device unlocks with, for labels: "Face ID", "Touch ID", or a generic name. */
async function unlockMethodName(): Promise<string> {
  const [types, enrolled] = await Promise.all([
    LocalAuthentication.supportedAuthenticationTypesAsync(),
    LocalAuthentication.isEnrolledAsync(),
  ]);

  if (!enrolled) return Platform.OS === 'ios' ? 'Passcode' : 'Screen lock';

  if (Platform.OS !== 'ios') return 'Biometrics';

  if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) return 'Face ID';

  if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) return 'Touch ID';

  return 'Passcode';
}

const DefaultUnlockMethod = Platform.OS === 'ios' ? 'Face ID' : 'Biometrics';

/** The device's unlock method by name; the platform's usual one until the device answers. */
export function useUnlockMethodName() {
  const [name, setName] = useState(DefaultUnlockMethod);

  useEffect(() => {
    let current = true;

    const resolve = async () => {
      try {
        const resolved = await unlockMethodName();

        if (current) setName(resolved);
      } catch {
        // The platform's usual name stands when the device cannot say.
      }
    };

    void resolve();

    return () => {
      current = false;
    };
  }, []);

  return name;
}
