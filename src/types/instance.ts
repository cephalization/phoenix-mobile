export type InstanceAuth =
  | { type: 'none' }
  | {
      type: 'oauth2';
      allowInsecureTransport: boolean;
      authorizationEndpoint: string;
      clientId: string;
      credentialKey: string;
      issuer: string;
      registrationEndpoint?: string;
      revocationEndpoint: string;
      tokenEndpoint: string;
    };

export type PhoenixInstance = {
  id: string;
  name: string;
  baseUrl: string;
  auth: InstanceAuth;
  createdAt: string;
  /**
   * Shows this instance only after the device verifies its owner (Face ID,
   * Touch ID, or the passcode). A gate on viewing: saved data is not encrypted.
   */
  requiresUnlock?: boolean;
};
