// Passwordless sign-in with Amazon Cognito, called straight from the browser (no SDK).
//
// One flow for everyone: enter your email, get a 6-digit code, type it in.
//   New address:     SignUp (no password) -> Cognito emails a confirmation code -> ConfirmSignUp,
//                    whose Session signs the person straight in (USER_AUTH).
//   Known address:   InitiateAuth USER_AUTH with EMAIL_OTP -> Cognito emails a code -> RespondToAuthChallenge.
// Tokens live in localStorage; the refresh token keeps the device signed in for the app client's
// refresh-token lifetime (90 days), and the ID token is refreshed quietly before it expires.

const STORE = 'wishfolio.auth';

export function createAuth({ region, userPoolClientId }) {
  const endpoint = `https://cognito-idp.${region}.amazonaws.com/`;
  const clientId = userPoolClientId;
  const listeners = new Set();
  let tokens = load();
  let pending = null; // { email, mode: 'signup' | 'signin', session }
  let refreshing = null;

  function load() {
    try { return JSON.parse(localStorage.getItem(STORE)) || null; } catch { return null; }
  }
  function save(t) {
    tokens = t;
    try { if (t) localStorage.setItem(STORE, JSON.stringify(t)); else localStorage.removeItem(STORE); } catch { /* private mode */ }
  }
  function decode(jwt) {
    const part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(escape(atob(part))));
  }
  function sessionFrom(t) {
    if (!t) return null;
    const claims = decode(t.idToken);
    return { idToken: t.idToken, user: { sub: claims.sub, email: claims.email } };
  }
  function emit(event) {
    const s = sessionFrom(tokens);
    for (const cb of listeners) cb(event, s);
  }

  async function call(action, body) {
    let res;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `AWSCognitoIdentityProviderService.${action}` },
        body: JSON.stringify(body),
      });
    } catch {
      const err = new Error("Can't reach the sign-in service. Check your connection and try again.");
      err.code = 'Network';
      throw err;
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const type = String(json.__type ?? '').split('#').pop();
      const err = new Error(friendly(type, json.message));
      err.code = type;
      throw err;
    }
    return json;
  }

  function friendly(type, message) {
    switch (type) {
      case 'CodeMismatchException': return "That code isn't right. Check the email and try again.";
      case 'ExpiredCodeException': return 'That code has expired. Send a new one.';
      case 'NotAuthorizedException':
        if (/session/i.test(message ?? '')) return 'That code has expired. Send a new one.';
        if (/Refresh Token/i.test(message ?? '')) return 'Your session has expired. Please sign in again.';
        return "That code isn't right. Send a new one and try again.";
      case 'InvalidParameterException': return /email/i.test(message ?? '') ? 'Enter a valid email address' : (message || 'Something went wrong');
      case 'LimitExceededException':
      case 'TooManyRequestsException':
      case 'TooManyFailedAttemptsException': return 'Too many attempts. Wait a few minutes and try again.';
      case 'AliasExistsException': return 'Another Wishfolio account already uses that email address';
      case 'CodeDeliveryFailureException': return "We couldn't send the code to that address. Check it and try again.";
      default: return message || 'Something went wrong. Please try again.';
    }
  }

  function signedIn(result) {
    save({
      idToken: result.IdToken,
      accessToken: result.AccessToken,
      refreshToken: result.RefreshToken ?? tokens?.refreshToken,
      expiresAt: Date.now() + (result.ExpiresIn ?? 3600) * 1000,
    });
    pending = null;
    emit('SIGNED_IN');
  }

  async function startSignIn(email) {
    const res = await call('InitiateAuth', {
      AuthFlow: 'USER_AUTH', ClientId: clientId,
      AuthParameters: { USERNAME: email, PREFERRED_CHALLENGE: 'EMAIL_OTP' },
    });
    if (res.ChallengeName !== 'EMAIL_OTP') throw new Error('Email sign-in is not available right now. Please try again later.');
    pending = { email, mode: 'signin', session: res.Session };
  }

  async function refresh() {
    if (!tokens?.refreshToken) return null;
    refreshing ??= call('InitiateAuth', { AuthFlow: 'REFRESH_TOKEN_AUTH', ClientId: clientId, AuthParameters: { REFRESH_TOKEN: tokens.refreshToken } })
      .then((res) => {
        save({
          ...tokens,
          idToken: res.AuthenticationResult.IdToken,
          accessToken: res.AuthenticationResult.AccessToken ?? tokens.accessToken,
          expiresAt: Date.now() + (res.AuthenticationResult.ExpiresIn ?? 3600) * 1000,
        });
      })
      .catch((err) => {
        if (err.code === 'NotAuthorizedException') { save(null); emit('SIGNED_OUT'); } else throw err;
      })
      .finally(() => { refreshing = null; });
    await refreshing;
    return sessionFrom(tokens);
  }

  // Cognito's own account calls (changing the email) take the access token. Devices signed in
  // before it was kept get one from a refresh.
  async function accessToken() {
    if (!tokens) throw new Error('Please sign in again');
    if (!tokens.accessToken || tokens.expiresAt - Date.now() < 5 * 60 * 1000) await refresh();
    if (!tokens?.accessToken) throw new Error('Please sign in again');
    return tokens.accessToken;
  }

  // Signing in or out in another tab updates this one too.
  window.addEventListener('storage', (e) => {
    if (e.key !== STORE) return;
    const had = Boolean(tokens);
    tokens = load();
    if (had && !tokens) emit('SIGNED_OUT');
    else if (!had && tokens) emit('SIGNED_IN');
  });

  return {
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    current: () => sessionFrom(tokens),

    /** The current session, refreshed if the ID token is about to expire; null when signed out. */
    async getSession() {
      if (!tokens) return null;
      if (tokens.expiresAt - Date.now() < 5 * 60 * 1000) {
        // A refresh that fails for any reason but Cognito refusing it (no network right after
        // waking up, say) leaves you signed in; the next call tries again.
        try { return await refresh(); } catch { return sessionFrom(tokens); }
      }
      return sessionFrom(tokens);
    },

    /** Gets a fresh ID token now. Null only when Cognito has ended the sign-in. */
    async refreshNow() {
      return refresh();
    },

    /** Emails a code to this address, creating the account the first time. */
    async sendCode(rawEmail) {
      const email = String(rawEmail ?? '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address');
      try {
        await call('SignUp', { ClientId: clientId, Username: email, UserAttributes: [{ Name: 'email', Value: email }] });
        pending = { email, mode: 'signup' };
        return;
      } catch (err) {
        if (err.code !== 'UsernameExistsException') throw err;
      }
      try {
        await startSignIn(email);
      } catch (err) {
        // Signed up before but never entered the code: send the sign-up code again.
        if (err.code !== 'UserNotConfirmedException') throw err;
        await call('ResendConfirmationCode', { ClientId: clientId, Username: email });
        pending = { email, mode: 'signup' };
      }
    },

    pendingEmail: () => pending?.email ?? '',

    async verifyCode(rawCode) {
      if (!pending) throw new Error('Start again with your email address');
      const code = String(rawCode ?? '').replace(/\D/g, '');
      if (code.length < 6) throw new Error('Enter the 6-digit code from the email');
      const { email } = pending;
      if (pending.mode === 'signup') {
        const res = await call('ConfirmSignUp', { ClientId: clientId, Username: email, ConfirmationCode: code });
        if (res.Session) {
          const auth = await call('InitiateAuth', { AuthFlow: 'USER_AUTH', ClientId: clientId, AuthParameters: { USERNAME: email }, Session: res.Session });
          if (auth.AuthenticationResult) return signedIn(auth.AuthenticationResult);
        }
        // Confirmed but not signed in (rare): ask for a sign-in code instead.
        await startSignIn(email);
        const err = new Error('Your email is confirmed. We sent one more code to finish signing in.');
        err.code = 'NeedsSecondCode';
        throw err;
      }
      const res = await call('RespondToAuthChallenge', {
        ClientId: clientId, ChallengeName: 'EMAIL_OTP', Session: pending.session,
        ChallengeResponses: { USERNAME: email, EMAIL_OTP_CODE: code },
      });
      if (res.AuthenticationResult) return signedIn(res.AuthenticationResult);
      if (res.Session) pending.session = res.Session; // wrong code: Cognito allows another try
      throw new Error("That code isn't right. Check the email and try again.");
    },

    async resend() {
      if (!pending) throw new Error('Start again with your email address');
      return this.sendCode(pending.email);
    },

    cancel() { pending = null; },

    // Email change: Cognito emails a code to the new address; the current one keeps working
    // until the code is entered. The account (and everything in it) stays the same.
    async startEmailChange(rawEmail) {
      const email = String(rawEmail ?? '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address');
      try {
        await call('UpdateUserAttributes', { AccessToken: await accessToken(), UserAttributes: [{ Name: 'email', Value: email }] });
      } catch (err) {
        if (err.code === 'AliasExistsException') throw new Error('Another Wishfolio account already uses that email address');
        throw err;
      }
      return email;
    },
    async resendEmailChangeCode() {
      await call('GetUserAttributeVerificationCode', { AccessToken: await accessToken(), AttributeName: 'email' });
    },
    async confirmEmailChange(rawCode) {
      const code = String(rawCode ?? '').replace(/\D/g, '');
      if (code.length < 6) throw new Error('Enter the 6-digit code from the email');
      await call('VerifyUserAttribute', { AccessToken: await accessToken(), AttributeName: 'email', Code: code });
      await refresh(); // a new ID token with the new email
    },

    async signOut() {
      const t = tokens;
      save(null);
      pending = null;
      emit('SIGNED_OUT');
      if (t?.refreshToken) await call('RevokeToken', { ClientId: clientId, Token: t.refreshToken }).catch(() => {});
    },
  };
}
