import type { LocalAuthenticationError } from 'expo-local-authentication';

import { unreachable } from '@/lib/unreachable';
import type { PhoenixInstance } from '@/types/instance';

/**
 * The instance the lock screen is up for, if any: the first instance on screen
 * that requires unlocking and has not been unlocked since the app last went to
 * the background.
 */
export function lockedInstanceInView({
  instances,
  unlocked,
  visibleIds,
}: {
  instances: readonly PhoenixInstance[];
  unlocked: Readonly<Record<string, true>>;
  /** The active instance first, then every instance a mounted route or pane shows. */
  visibleIds: readonly (string | null | undefined)[];
}): PhoenixInstance | undefined {
  for (const id of visibleIds) {
    const instance = instances.find((item) => item.id === id);

    if (instance?.requiresUnlock && !unlocked[instance.id]) return instance;
  }

  return undefined;
}

/**
 * Whether a connection saved over existing ones starts locked. Signing in
 * again or re-adding a URL replaces the stored instance, and that must not be
 * a way to drop its lock.
 */
export function inheritsLock(replaced: readonly PhoenixInstance[], instance: PhoenixInstance) {
  return instance.requiresUnlock === true || replaced.some((item) => item.requiresUnlock === true);
}

/** What to tell the person when unlocking did not succeed; null when they simply cancelled. */
export function unlockFailureMessage(error: LocalAuthenticationError): string | null {
  switch (error) {
    case 'user_cancel':
    case 'system_cancel':
    case 'app_cancel':
    case 'user_fallback':
      return null;
    case 'not_enrolled':
    case 'passcode_not_set':
      return 'Set a passcode on this device to unlock.';
    case 'lockout':
      return 'Too many attempts. Unlock this device with its passcode, then try again.';
    case 'not_available':
      return 'This device cannot verify it’s you right now.';
    case 'authentication_failed':
      return 'That didn’t match. Try again.';
    case 'timeout':
    case 'no_space':
    case 'unable_to_process':
    case 'invalid_context':
    case 'unknown':
      return 'Unlocking didn’t finish. Try again.';
    default:
      return unreachable(error);
  }
}
