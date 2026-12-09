import type * as ExpoCrypto from 'expo-crypto';
import type * as ExpoSecureStore from 'expo-secure-store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import type { JsonObject } from '@/lib/json';
import { requestBodyText, requestUrl } from '@/test/fetch-calls';
import type { PhoenixInstance } from '@/types/instance';

import { DEVICE_CODE_GRANT } from './oauth';
import { awaitQrApproval, claimQrSignIn, parseQrSignInUrl } from './qr';
import { getAuthorizationHeaders } from './session';

const secureStore = vi.hoisted(() => {
  const values = new Map<string, string>();

  return {
    values,
    deleteItemAsync: vi.fn<typeof ExpoSecureStore.deleteItemAsync>(async (key) => {
      values.delete(key);
    }),
    getItemAsync: vi.fn<typeof ExpoSecureStore.getItemAsync>(
      async (key) => values.get(key) ?? null,
    ),
    setItemAsync: vi.fn<typeof ExpoSecureStore.setItemAsync>(async (key, value) => {
      values.set(key, value);
    }),
  };
});

vi.mock('expo-secure-store', () => secureStore);

vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digest: vi.fn<typeof ExpoCrypto.digest>(),
  getRandomBytesAsync: vi.fn<typeof ExpoCrypto.getRandomBytesAsync>(),
}));

const baseUrl = 'https://phoenix.example.test/phoenix';
const scan = { baseUrl, code: 'one-time-code' };

function json(body: JsonObject, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function metadata(grants: string[]): Response {
  return json({
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}/oauth2/authorize`,
    token_endpoint: `${baseUrl}/oauth2/token`,
    revocation_endpoint: `${baseUrl}/oauth2/revoke`,
    registration_endpoint: `${baseUrl}/oauth2/register`,
    response_types_supported: ['code'],
    grant_types_supported: grants,
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  });
}

function registration(clientId: string): Response {
  return json({
    client_id: clientId,
    redirect_uris: ['phoenixmobile://oauth/callback'],
    grant_types: ['authorization_code', 'refresh_token', DEVICE_CODE_GRANT],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
}

const claimed = {
  confirmation_code: '42',
  device_code: 'device-code',
  expires_in: 180,
  interval: 5,
};

const tokens = {
  access_token: 'access-qr',
  refresh_token: 'refresh-qr',
  expires_in: 3600,
  token_type: 'Bearer',
};

function saved(clientId: string): PhoenixInstance {
  return {
    id: 'saved',
    name: 'Work',
    baseUrl,
    auth: {
      type: 'oauth2',
      allowInsecureTransport: false,
      authorizationEndpoint: `${baseUrl}/oauth2/authorize`,
      clientId,
      credentialKey: 'phoenix.oauth.saved',
      issuer: baseUrl,
      registrationEndpoint: `${baseUrl}/oauth2/register`,
      revocationEndpoint: `${baseUrl}/oauth2/revoke`,
      tokenEndpoint: `${baseUrl}/oauth2/token`,
    },
    createdAt: '2026-07-24T00:00:00.000Z',
    requiresUnlock: true,
  };
}

describe('parseQrSignInUrl', () => {
  it('reads the server and code from the URL Phoenix shows', () => {
    expect(parseQrSignInUrl('http://192.168.1.20:6006/qr-sign-in#abc')).toEqual({
      baseUrl: 'http://192.168.1.20:6006',
      code: 'abc',
    });
  });

  it('keeps a root path the server is mounted under', () => {
    expect(parseQrSignInUrl(`${baseUrl}/qr-sign-in#abc`)).toEqual({ baseUrl, code: 'abc' });
  });

  it.each([
    ['another QR code', 'https://example.test/menu'],
    ['text', 'WIFI:S:home;;'],
    ['a missing code', `${baseUrl}/qr-sign-in`],
    ['an overlong code', `${baseUrl}/qr-sign-in#${'a'.repeat(65)}`],
    ['a credential in the address', 'https://user:pass@phoenix.example.test/qr-sign-in#abc'],
    ['another scheme', 'phoenixmobile://host/qr-sign-in#abc'],
  ])('ignores %s', (_label, value) => {
    expect(parseQrSignInUrl(value)).toBeNull();
  });
});

describe('QR code sign-in', () => {
  beforeEach(() => {
    secureStore.values.clear();
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-07-24T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('refuses a server that does not list the device-code grant', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => metadata(['authorization_code', 'refresh_token'])),
    );

    await expect(claimQrSignIn(scan, { allowInsecureTransport: false })).rejects.toMatchObject({
      code: 'unavailable',
    });
  });

  it('describes a new connection from the scan alone', async () => {
    const sent = new Map<string, string>();

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = requestUrl(input);

      if (url.endsWith('/oauth2/register')) {
        sent.set('register', requestBodyText(init));

        return registration('client-new');
      }

      if (url.endsWith('/auth/qr-sign-in/claim')) {
        sent.set('claim', requestBodyText(init));

        return json(claimed);
      }

      return metadata(['authorization_code', 'refresh_token', DEVICE_CODE_GRANT]);
    });

    vi.stubGlobal('fetch', fetchMock);

    const claim = await claimQrSignIn(scan, { allowInsecureTransport: false });

    expect(sent.get('register')).toContain(DEVICE_CODE_GRANT);
    expect(JSON.parse(sent.get('claim') ?? '')).toEqual({
      code: 'one-time-code',
      client_id: 'client-new',
    });
    expect(claim.confirmationCode).toBe('42');
    expect(claim.replaced).toBeNull();
    expect(claim.instance).toMatchObject({
      name: 'phoenix.example.test',
      baseUrl,
      auth: { type: 'oauth2', clientId: 'client-new', issuer: baseUrl },
    });
    expect(secureStore.values.size).toBe(0);
  });

  it('registers a new client when the saved one cannot use QR codes', async () => {
    const claimClients: string[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = requestUrl(input);

      if (url.endsWith('/oauth2/register')) return registration('client-qr');

      if (url.endsWith('/auth/qr-sign-in/claim')) {
        const body: { client_id: string } = JSON.parse(requestBodyText(init));
        claimClients.push(body.client_id);

        return body.client_id === 'client-old' ? json({ detail: 'no' }, 400) : json(claimed);
      }

      return metadata(['authorization_code', 'refresh_token', DEVICE_CODE_GRANT]);
    });

    vi.stubGlobal('fetch', fetchMock);
    const existing = saved('client-old');
    const claim = await claimQrSignIn(scan, { allowInsecureTransport: false, existing });

    expect(claimClients).toEqual(['client-old', 'client-qr']);
    expect(claim.replaced).toBe(existing);
    expect(claim.instance).toMatchObject({
      id: 'saved',
      name: 'Work',
      requiresUnlock: true,
      auth: { clientId: 'client-qr', credentialKey: 'phoenix.oauth.saved' },
    });
  });

  it('waits for approval, then refreshes without naming a resource', async () => {
    const tokenBodies: URLSearchParams[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = requestUrl(input);

      if (url.endsWith('/oauth2/register')) return registration('client-new');

      if (url.endsWith('/auth/qr-sign-in/claim')) return json(claimed);

      if (url.endsWith('/oauth2/token')) {
        const body = init?.body;

        if (!(body instanceof URLSearchParams)) throw new Error('Expected a form body.');
        tokenBodies.push(body);

        if (body.get('grant_type') === 'refresh_token') {
          return json({ ...tokens, access_token: 'access-refreshed' });
        }

        return tokenBodies.length === 1
          ? json({ error: 'authorization_pending' }, 400)
          : json({ ...tokens, expires_in: 30 });
      }

      return metadata(['authorization_code', 'refresh_token', DEVICE_CODE_GRANT]);
    });

    vi.stubGlobal('fetch', fetchMock);
    const claim = await claimQrSignIn(scan, { allowInsecureTransport: false });
    const approval = awaitQrApproval(claim, new AbortController().signal);

    await vi.advanceTimersByTimeAsync(10_000);
    const instance = await approval;

    expect(tokenBodies[0]?.get('grant_type')).toBe(DEVICE_CODE_GRANT);
    expect(tokenBodies[0]?.get('device_code')).toBe('device-code');

    // The access token is inside the refresh margin, so this refreshes.
    await expect(getAuthorizationHeaders(instance)).resolves.toEqual({
      Authorization: 'Bearer access-refreshed',
    });
    expect(tokenBodies[2]?.get('grant_type')).toBe('refresh_token');
    expect(tokenBodies[2]?.has('resource')).toBe(false);
  });

  it('stops when Phoenix reports the request denied or expired', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input);

      if (url.endsWith('/oauth2/register')) return registration('client-new');

      if (url.endsWith('/auth/qr-sign-in/claim')) return json(claimed);

      if (url.endsWith('/oauth2/token')) return json({ error: 'expired_token' }, 400);

      return metadata(['authorization_code', 'refresh_token', DEVICE_CODE_GRANT]);
    });

    vi.stubGlobal('fetch', fetchMock);
    const claim = await claimQrSignIn(scan, { allowInsecureTransport: false });
    const settled = Promise.allSettled([awaitQrApproval(claim, new AbortController().signal)]);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(await settled).toMatchObject([
      { status: 'rejected', reason: { code: 'login_required' } },
    ]);
    expect(secureStore.values.size).toBe(0);
  });

  it('stops waiting when the screen is closed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = requestUrl(input);

        if (url.endsWith('/oauth2/register')) return registration('client-new');

        if (url.endsWith('/auth/qr-sign-in/claim')) return json(claimed);

        return metadata(['authorization_code', 'refresh_token', DEVICE_CODE_GRANT]);
      }),
    );

    const claim = await claimQrSignIn(scan, { allowInsecureTransport: false });
    const controller = new AbortController();

    const settled = Promise.allSettled([awaitQrApproval(claim, controller.signal)]);

    controller.abort();
    expect(await settled).toMatchObject([{ status: 'rejected', reason: { code: 'cancelled' } }]);
  });
});
