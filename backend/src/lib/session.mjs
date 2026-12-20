// Sign-in that keeps you signed in: the browser never holds the 90-day Cognito refresh token.
// It lives in an HttpOnly, Secure, SameSite=Strict cookie set by wishfolio.org itself (the API is
// served from wishfolio.org/api), which Safari keeps for the cookie's full lifetime. The browser
// keeps only the short-lived ID and access tokens, in memory, and gets new ones from /auth/refresh.
//
//   POST /auth/start   { email }                         emails a code (signs up a new address)
//   POST /auth/verify  { email, code, flow, session }     checks the code; sets the cookie
//   POST /auth/refresh                                    new tokens from the cookie (204-free: 200 or 401)
//   POST /auth/signout                                    ends the sign-in and clears the cookie
//
// The browser extension can't use the website's cookie, so it sends { client: 'extension' }: it gets
// the refresh token in the response body, keeps it in the extension's own storage, and sends it
// back as { client: 'extension', refreshToken } to refresh or sign out. No cookie is set for it.

import { HttpError } from './auth.mjs';

export const COOKIE = 'wf_session';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function sessionCookie(value, maxAgeSeconds) {
  return `${COOKIE}=${value}; Path=/api/auth; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`;
}

export function readCookie(event, name = COOKIE) {
  const all = [...(event.cookies ?? []), ...String(event.headers?.cookie ?? '').split(';')];
  for (const c of all) {
    const [k, ...v] = c.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

// Cognito's error names, in words people can act on.
function friendly(e) {
  switch (e?.name) {
    case 'CodeMismatchException': return new HttpError(400, "That code isn't right. Check the email and try again.", 'bad_code');
    case 'ExpiredCodeException': return new HttpError(400, 'That code has expired. Send a new one.', 'expired_code');
    case 'NotAuthorizedException':
      return /session/i.test(e.message ?? '') ? new HttpError(400, 'That code has expired. Send a new one.', 'expired_code')
        : new HttpError(400, "That code isn't right. Send a new one and try again.", 'bad_code');
    case 'LimitExceededException': case 'TooManyRequestsException': case 'TooManyFailedAttemptsException':
      return new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
    case 'CodeDeliveryFailureException': return new HttpError(400, "We couldn't send the code to that address. Check it and try again.");
    case 'InvalidParameterException': return new HttpError(400, /email/i.test(e.message ?? '') ? 'Enter a valid email address' : 'Something was not right. Please try again.');
    default: return null;
  }
}

/**
 * @param {object} deps
 * @param {object} deps.cognito  { call(action, input) } → Cognito API response (see handlers/api.mjs)
 * @param {string} deps.clientId
 * @param {number} deps.days     how long the cookie (and Cognito's refresh token) lasts
 */
export function createSessionRoutes({ cognito, clientId, days = 90 }) {
  const maxAge = days * 24 * 3600;
  const call = async (action, input) => {
    try { return await cognito.call(action, { ClientId: clientId, ...input }); }
    catch (e) { throw friendly(e) ?? e; }
  };
  const tokens = (r) => ({ idToken: r.IdToken, accessToken: r.AccessToken, expiresIn: r.ExpiresIn ?? 3600 });
  const withCookie = (body, refreshToken) => ({ status: 200, body, cookies: [sessionCookie(refreshToken, maxAge)] });
  const clear = [sessionCookie('', 0)];
  const signedIn = (body, r) => (body.client === 'extension'
    ? { status: 200, body: { ...tokens(r), refreshToken: r.RefreshToken } }
    : withCookie(tokens(r), r.RefreshToken));

  async function signInCode(email) {
    const r = await call('InitiateAuth', { AuthFlow: 'USER_AUTH', AuthParameters: { USERNAME: email, PREFERRED_CHALLENGE: 'EMAIL_OTP' } });
    if (r.ChallengeName !== 'EMAIL_OTP') throw new HttpError(503, 'Email sign-in is not available right now. Please try again later.');
    return { flow: 'signin', session: r.Session };
  }

  return {
    async start(body) {
      const email = String(body.email ?? '').trim().toLowerCase();
      if (!EMAIL.test(email)) throw new HttpError(400, 'Enter a valid email address');
      try {
        await call('SignUp', { Username: email, UserAttributes: [{ Name: 'email', Value: email }] });
        return { email, flow: 'signup' };
      } catch (e) {
        if (e?.name !== 'UsernameExistsException') throw e;
      }
      try {
        return { email, ...(await signInCode(email)) };
      } catch (e) {
        if (e?.name !== 'UserNotConfirmedException') throw e;
        // Signed up before but never entered the code: send the sign-up code again.
        await call('ResendConfirmationCode', { Username: email });
        return { email, flow: 'signup' };
      }
    },

    async verify(body) {
      const email = String(body.email ?? '').trim().toLowerCase();
      const code = String(body.code ?? '').replace(/\D/g, '');
      if (!EMAIL.test(email)) throw new HttpError(400, 'Start again with your email address');
      if (code.length < 6) throw new HttpError(400, 'Enter the 6-digit code from the email');
      if (body.flow === 'signup') {
        const confirmed = await call('ConfirmSignUp', { Username: email, ConfirmationCode: code });
        if (confirmed.Session) {
          const r = await call('InitiateAuth', { AuthFlow: 'USER_AUTH', AuthParameters: { USERNAME: email }, Session: confirmed.Session });
          if (r.AuthenticationResult) return signedIn(body, r.AuthenticationResult);
        }
        // Confirmed but not signed in (rare): one more code finishes it.
        return { status: 202, body: { email, ...(await signInCode(email)), message: 'Your email is confirmed. We sent one more code to finish signing in.' } };
      }
      if (typeof body.session !== 'string' || !body.session) throw new HttpError(400, 'Start again with your email address');
      const r = await call('RespondToAuthChallenge', {
        ChallengeName: 'EMAIL_OTP', Session: body.session, ChallengeResponses: { USERNAME: email, EMAIL_OTP_CODE: code },
      });
      if (r.AuthenticationResult) return signedIn(body, r.AuthenticationResult);
      // A wrong code: Cognito hands back a new session for another try.
      throw Object.assign(new HttpError(400, "That code isn't right. Check the email and try again.", 'bad_code'), { session: r.Session });
    },

    async refresh(body, event) {
      if (body.client === 'extension') {
        if (typeof body.refreshToken !== 'string' || !body.refreshToken) return { status: 401, body: { error: 'Not signed in' } };
        try {
          const r = await call('InitiateAuth', { AuthFlow: 'REFRESH_TOKEN_AUTH', AuthParameters: { REFRESH_TOKEN: body.refreshToken } });
          return { status: 200, body: tokens(r.AuthenticationResult) };
        } catch (e) {
          if (e instanceof HttpError && e.status === 400) return { status: 401, body: { error: 'Your sign-in has ended. Please sign in again.' } };
          throw e;
        }
      }
      // A device signed in before cookies were used sends its stored refresh token once to move it into the cookie.
      const fromCookie = readCookie(event);
      const rt = fromCookie || (typeof body.refreshToken === 'string' ? body.refreshToken : '');
      if (!rt) return { status: 401, body: { error: 'Not signed in' }, cookies: clear };
      try {
        const r = await call('InitiateAuth', { AuthFlow: 'REFRESH_TOKEN_AUTH', AuthParameters: { REFRESH_TOKEN: rt } });
        const out = { status: 200, body: tokens(r.AuthenticationResult) };
        if (!fromCookie) out.cookies = [sessionCookie(rt, maxAge)];
        return out;
      } catch (e) {
        if (e instanceof HttpError && e.status === 400) return { status: 401, body: { error: 'Your sign-in has ended. Please sign in again.' }, cookies: clear };
        throw e;
      }
    },

    async signout(body, event) {
      if (body.client === 'extension') {
        if (typeof body.refreshToken === 'string' && body.refreshToken) await call('RevokeToken', { Token: body.refreshToken }).catch(() => {});
        return { status: 204 };
      }
      const rt = readCookie(event);
      if (rt) await call('RevokeToken', { Token: rt }).catch(() => {});
      return { status: 204, cookies: clear };
    },
  };
}
