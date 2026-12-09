import { z } from 'zod';

import { createInstanceId, normalizePhoenixUrl } from '@/lib/phoenix';
import type { PhoenixInstance } from '@/types/instance';

import { discoverOAuthServer, PhoenixAuthError, registerOAuthClient } from './oauth';
import { exchangeDeviceCode } from './session';

/** The page Phoenix's QR code opens; the code rides in the URL fragment. */
const QR_SIGN_IN_PATH = '/qr-sign-in';
const CLAIM_PATH = '/auth/qr-sign-in/claim';
const CLAIM_TIMEOUT_MS = 15_000;

/** Added to the wait between polls each time Phoenix limits them. */
const SLOW_DOWN_MS = 5_000;

const claimSchema = z.object({
  confirmation_code: z.string().min(1),
  device_code: z.string().min(1),
  expires_in: z.number().positive(),
  interval: z.number().positive(),
});

const problemSchema = z.object({ detail: z.string() });

/** What a Phoenix sign-in QR code says: which server, and its one-time code. */
export type QrSignInScan = { baseUrl: string; code: string };

/** A scanned code Phoenix accepted and now waits for the user to approve. */
export type QrSignInClaim = {
  /** The connection as it will be saved once approved. */
  instance: PhoenixInstance;
  /** The saved connection this sign-in renews, if any. */
  replaced: PhoenixInstance | null;
  /** The number the user types into Phoenix to approve this device. */
  confirmationCode: string;
  deviceCode: string;
  expiresAt: number;
  intervalMs: number;
};

/**
 * Reads the QR code Phoenix shows under Profile > Account. Null for anything
 * else a camera might see, so the scanner can keep looking.
 */
export function parseQrSignInUrl(value: string): QrSignInScan | null {
  let url: URL;

  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }

  const code = url.hash.slice(1);

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    !url.pathname.endsWith(QR_SIGN_IN_PATH) ||
    code.length === 0 ||
    code.length > 64
  ) {
    return null;
  }

  const root = url.pathname.slice(0, -QR_SIGN_IN_PATH.length);

  return { baseUrl: normalizePhoenixUrl(`${url.origin}${root}`), code };
}

/** True when signing in would send tokens over plain HTTP. */
export function isInsecureScan(scan: QrSignInScan): boolean {
  return scan.baseUrl.startsWith('http:');
}

/**
 * Claims a scanned code for this device. `existing` is the saved connection to
 * the same server, which keeps its identity and settings; without one the scan
 * describes a new connection. Nothing is saved until the sign-in is approved.
 */
export async function claimQrSignIn(
  scan: QrSignInScan,
  options: { allowInsecureTransport: boolean; existing?: PhoenixInstance; now?: number },
): Promise<QrSignInClaim> {
  const { existing } = options;
  const server = await discoverOAuthServer(scan.baseUrl, options.allowInsecureTransport);

  if (!server.qrSignIn) {
    throw new PhoenixAuthError(
      'This Phoenix server does not sign in apps with a QR code. Add it by its address instead.',
      'unavailable',
    );
  }

  const { metadata } = server;

  // A client registered before QR sign-in lacks the grant; Phoenix says so
  // before it spends the code, so a new client can claim with the same code.
  const savedClientId =
    existing?.auth.type === 'oauth2' && existing.auth.issuer === metadata.issuer
      ? existing.auth.clientId
      : null;

  let clientId = savedClientId ?? (await registerOAuthClient(metadata, true));
  let claimed = await postClaim(scan, clientId);

  if (claimed === 'client_rejected' && savedClientId) {
    clientId = await registerOAuthClient(metadata, true);
    claimed = await postClaim(scan, clientId);
  }

  if (claimed === 'client_rejected') {
    throw new PhoenixAuthError(
      'This Phoenix server does not let apps sign in with a QR code.',
      'unavailable',
    );
  }

  const id = existing?.id ?? createInstanceId();

  const instance: PhoenixInstance = {
    id,
    name: existing?.name ?? new URL(scan.baseUrl).host,
    baseUrl: scan.baseUrl,
    auth: {
      ...metadata,
      clientId,
      credentialKey:
        existing?.auth.type === 'oauth2' ? existing.auth.credentialKey : `phoenix.oauth.${id}`,
    },
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  };

  if (existing?.requiresUnlock) instance.requiresUnlock = true;

  return {
    instance,
    replaced: existing ?? null,
    confirmationCode: claimed.confirmation_code,
    deviceCode: claimed.device_code,
    expiresAt: (options.now ?? Date.now()) + claimed.expires_in * 1_000,
    intervalMs: claimed.interval * 1_000,
  };
}

/**
 * Waits for the user to approve the claim in Phoenix, then stores the tokens.
 * Rejects when the request is denied, expires, or `signal` aborts.
 */
export async function awaitQrApproval(
  claim: QrSignInClaim,
  signal: AbortSignal,
): Promise<PhoenixInstance> {
  let intervalMs = claim.intervalMs;

  while (Date.now() < claim.expiresAt) {
    await wait(intervalMs, signal);

    const result = await exchangeDeviceCode(
      claim.instance,
      claim.deviceCode,
      claim.replaced ?? undefined,
    );

    if (result === 'signed_in') return claim.instance;

    if (result === 'slow_down') intervalMs += SLOW_DOWN_MS;
  }

  throw new PhoenixAuthError(
    'The sign-in ran out of time. Show a new code in Phoenix and scan it again.',
    'login_required',
  );
}

async function postClaim(
  scan: QrSignInScan,
  clientId: string,
): Promise<z.infer<typeof claimSchema> | 'client_rejected'> {
  let response: Response;

  try {
    response = await fetch(`${scan.baseUrl}${CLAIM_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: scan.code, client_id: clientId }),
      redirect: 'error',
      signal: AbortSignal.timeout(CLAIM_TIMEOUT_MS),
    });
  } catch {
    throw new PhoenixAuthError('Could not reach Phoenix to use this QR code.', 'network');
  }

  if (response.status === 400) return 'client_rejected';

  if (response.status === 429) {
    throw new PhoenixAuthError(
      'Too many attempts. Wait a minute, then scan a new code.',
      'unavailable',
    );
  }

  if (response.status === 404) {
    throw new PhoenixAuthError(
      'This QR code is no longer valid. Show a new code in Phoenix and scan it again.',
      'login_required',
    );
  }

  if (!response.ok) {
    const problem = problemSchema.safeParse(await response.json().catch(() => null));

    throw new PhoenixAuthError(
      problem.success
        ? problem.data.detail
        : `Phoenix rejected this QR code with HTTP ${response.status}.`,
      'invalid_server',
    );
  }

  try {
    return claimSchema.parse(await response.json());
  } catch {
    throw new PhoenixAuthError('Phoenix returned an invalid QR code sign-in.', 'invalid_server');
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancelled = () =>
      reject(new PhoenixAuthError('Phoenix sign-in was cancelled.', 'cancelled'));

    if (signal.aborted) {
      cancelled();

      return;
    }

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      cancelled();
    };

    signal.addEventListener('abort', onAbort, { once: true });
  });
}
