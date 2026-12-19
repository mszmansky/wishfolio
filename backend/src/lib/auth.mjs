// Verifies Cognito-issued ID tokens (RS256, published as JWKS by the user pool).

import { createRemoteJWKSet, jwtVerify } from 'jose';

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

export const cognitoIssuer = (region, userPoolId) => `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;

/**
 * @param {object} opts
 * @param {string} opts.region
 * @param {string} opts.userPoolId
 * @param {string} opts.clientId   the web app client; ID tokens carry it as the audience
 */
export function createCognitoVerifier({ region, userPoolId, clientId, jwks } = {}) {
  const issuer = cognitoIssuer(region, userPoolId);
  // Cognito's signing keys are fetched once per cold start and cached; allow a slow fetch.
  const keySet = jwks ?? createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`), { timeoutDuration: 10_000 });

  return async function verify(authorizationHeader) {
    const token = /^Bearer\s+(.+)$/i.exec(authorizationHeader ?? '')?.[1];
    if (!token) throw new HttpError(401, 'Sign in required');
    let payload;
    try {
      ({ payload } = await jwtVerify(token, keySet, { issuer, audience: clientId }));
    } catch (e) {
      // A bad, expired or foreign token: the browser refreshes its token and tries again.
      if (/^ERR_(JWT|JWS)_|^ERR_JWKS_NO_MATCHING_KEY$/.test(e?.code ?? '')) throw new HttpError(401, 'Your session has expired. Please sign in again.');
      // Anything else (Cognito's keys couldn't be fetched) is our problem, not the sign-in's.
      console.error('Token check failed', e);
      throw new HttpError(503, 'Wishfolio is having trouble right now. Please try again in a moment.');
    }
    if (payload.token_use !== 'id') throw new HttpError(401, 'Sign in required');
    const email = String(payload.email ?? '').toLowerCase();
    if (!payload.sub || !email) throw new HttpError(401, 'Token is missing user details');
    if (payload.email_verified !== true && payload.email_verified !== 'true') throw new HttpError(403, 'Confirm your email address first');
    return { sub: payload.sub, email };
  };
}
