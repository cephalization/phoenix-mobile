import { describe, expect, it } from 'vite-plus/test';

import type { PhoenixInstance } from '@/types/instance';

import { inheritsLock, lockedInstanceInView, unlockFailureMessage } from './model';

function instance(id: string, requiresUnlock?: boolean): PhoenixInstance {
  const base: PhoenixInstance = {
    id,
    name: id,
    baseUrl: `https://${id}.example.com`,
    auth: { type: 'none' },
    createdAt: '2026-12-07T00:00:00.000Z',
  };

  return requiresUnlock === undefined ? base : { ...base, requiresUnlock };
}

const open = instance('open');
const locked = instance('locked', true);
const alsoLocked = instance('also-locked', true);
const instances = [open, locked, alsoLocked];

describe('lockedInstanceInView', () => {
  it('shows nothing for instances that do not require unlocking', () => {
    expect(lockedInstanceInView({ instances, unlocked: {}, visibleIds: ['open'] })).toBeUndefined();
  });

  it('locks a visible instance until it is unlocked', () => {
    expect(lockedInstanceInView({ instances, unlocked: {}, visibleIds: ['locked'] })).toBe(locked);

    expect(
      lockedInstanceInView({
        instances,
        unlocked: { locked: true },
        visibleIds: ['locked'],
      }),
    ).toBeUndefined();
  });

  it('locks for an instance a deeper route shows, not only the active one', () => {
    expect(
      lockedInstanceInView({
        instances,
        unlocked: {},
        visibleIds: ['open', null, undefined, 'locked'],
      }),
    ).toBe(locked);
  });

  it('asks for the next locked instance once the first is unlocked', () => {
    expect(
      lockedInstanceInView({
        instances,
        unlocked: { locked: true },
        visibleIds: ['locked', 'also-locked'],
      }),
    ).toBe(alsoLocked);
  });

  it('ignores ids of instances that were removed', () => {
    expect(lockedInstanceInView({ instances, unlocked: {}, visibleIds: ['gone'] })).toBeUndefined();
  });
});

describe('inheritsLock', () => {
  it('keeps the lock when a locked connection is replaced', () => {
    expect(inheritsLock([locked], instance('replacement'))).toBe(true);
  });

  it('stays unlocked when nothing replaced was locked', () => {
    expect(inheritsLock([open], instance('replacement'))).toBe(false);
    expect(inheritsLock([], instance('replacement'))).toBe(false);
  });

  it('keeps a lock the new connection already carries', () => {
    expect(inheritsLock([], instance('replacement', true))).toBe(true);
  });
});

describe('unlockFailureMessage', () => {
  it('says nothing when the person cancelled', () => {
    expect(unlockFailureMessage('user_cancel')).toBeNull();
    expect(unlockFailureMessage('system_cancel')).toBeNull();
  });

  it('explains a device without a passcode', () => {
    expect(unlockFailureMessage('passcode_not_set')).toBe(
      'Set a passcode on this device to unlock.',
    );
  });
});
