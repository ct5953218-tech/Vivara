// Identity module: the one place that knows how a person proves who they are.
// The real CID source and login method are [OPEN]; until then the mock accepts
// any well-formed CID. Replacing it means writing another IdentityProvider.

export interface VerifiedIdentity {
  cid: string;
  displayName?: string;
  phone?: string;
}

export interface IdentityProvider {
  readonly name: string;
  /** Returns the verified identity, or null if the credentials are not accepted. */
  verify(credentials: Record<string, unknown>): Promise<VerifiedIdentity | null>;
}

export class MockIdentityProvider implements IdentityProvider {
  readonly name = 'mock';

  constructor(private isValidCid: (cid: string) => Promise<boolean>) {}

  async verify(credentials: Record<string, unknown>): Promise<VerifiedIdentity | null> {
    const cid = typeof credentials.cid === 'string' ? credentials.cid.replace(/[\s-]/g, '') : '';
    if (!(await this.isValidCid(cid))) return null;
    const displayName = typeof credentials.displayName === 'string' ? credentials.displayName : undefined;
    return { cid, displayName };
  }
}
