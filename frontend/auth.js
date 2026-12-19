// Sign-in, kept for 90 days by a cookie.
//
// The 90-day Cognito refresh token never touches this page: wishfolio.org keeps it in an
// HttpOnly, Secure cookie (see backend/src/lib/session.mjs). This module holds only the
// short-lived ID and access tokens, in memory, and gets fresh ones from /api/auth/refresh,
// which is also how an open tab or a new visit finds out you're still signed in.
//
// One flow for everyone: enter your email, get a 6-digit code, type it in (the server signs up a
// new address or signs in a known one). Changing your email talks to Cognito directly with the
// access token.

const OLD_STORE = 'wishfolio.auth'; // where devices kept tokens before the cookie
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('wishfolio-auth') : null;

export function createAuth({ apiUrl, region }) {
  const listeners = new Set();
  let tokens = null;      // { idToken, accessToken, expiresAt }
  let checked = false;    // asked the server about the cookie yet?
  let pending = null;     // { email, flow, session }
  let refreshing = null;

  function decode(jwt) {
    const part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(escape(atob(part))));
  }
  const sessionFrom = (t) => {
    if (!t) return null;
    const claims = decode(t.idToken);
    return { idToken: t.idToken, user: { sub: claims.sub, email: claims.email } };
  };
  function emit(event) {
    const s = sessionFrom(tokens);
    for (const cb of listeners) cb(event, s);
  }
  const keep = (r) => {
    tokens = { idToken: r.idToken, accessToken: r.accessToken, expiresAt: Date.now() + (r.expiresIn ?? 3600) * 1000 };
  };

  async function post(path, body) {
    let res;
    try {
      res = await fetch(`${apiUrl}/auth/${path}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
    } catch {
      const err = new Error("Can't reach Wishfolio. Check your connection and try again.");
      err.code = 'Network';
      throw err;
    }
    const json = res.status === 204 ? {} : await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(json.error || 'Something went wrong. Please try again.');
      err.status = res.status;
      err.code = json.code;
      err.session = json.session;
      throw err;
    }
    return { status: res.status, body: json };
  }

  // Fresh tokens from the cookie. Null when there's no sign-in (no cookie, or it has ended);
  // throws only when the server can't be reached, so a blip never signs anyone out.
  async function refresh() {
    refreshing ??= (async () => {
      let old = null;
      try { old = JSON.parse(localStorage.getItem(OLD_STORE))?.refreshToken ?? null; } catch { /* none */ }
      try {
        const { body } = await post('refresh', old ? { refreshToken: old } : {});
        keep(body);
      } catch (err) {
        if (err.status !== 401) throw err;
        tokens = null;
      } finally {
        checked = true;
        try { localStorage.removeItem(OLD_STORE); } catch { /* private mode */ }
      }
    })().finally(() => { refreshing = null; });
    await refreshing;
    return sessionFrom(tokens);
  }

  async function cognito(action, body) {
    let res;
    try {
      res = await fetch(`https://cognito-idp.${region}.amazonaws.com/`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `AWSCognitoIdentityProviderService.${action}` },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error("Can't reach the sign-in service. Check your connection and try again.");
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const type = String(json.__type ?? '').split('#').pop();
      const msg = {
        CodeMismatchException: "That code isn't right. Check the email and try again.",
        ExpiredCodeException: 'That code has expired. Send a new one.',
        AliasExistsException: 'Another Wishfolio account already uses that email address',
        LimitExceededException: 'Too many attempts. Wait a few minutes and try again.',
        TooManyRequestsException: 'Too many attempts. Wait a few minutes and try again.',
        InvalidParameterException: 'Enter a valid email address',
      }[type];
      throw new Error(msg || json.message || 'Something went wrong. Please try again.');
    }
    return json;
  }

  async function accessToken() {
    if (!tokens || tokens.expiresAt - Date.now() < 5 * 60 * 1000) await refresh();
    if (!tokens?.accessToken) throw new Error('Please sign in again');
    return tokens.accessToken;
  }

  // Signing in or out in another tab updates this one too.
  channel?.addEventListener('message', async (e) => {
    if (e.data === 'signed-out') { tokens = null; pending = null; emit('SIGNED_OUT'); }
    if (e.data === 'signed-in' && !tokens) { await refresh().catch(() => {}); if (tokens) emit('SIGNED_IN'); }
  });

  return {
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    current: () => sessionFrom(tokens),

    /** The current session, refreshed from the cookie when needed; null when signed out. */
    async getSession() {
      if (!tokens) {
        if (checked) return null;
        try { return await refresh(); } catch { return null; }
      }
      if (tokens.expiresAt - Date.now() < 5 * 60 * 1000) {
        // A failed refresh (no network right after waking up, say) keeps you signed in; the next call tries again.
        try { return await refresh(); } catch { return sessionFrom(tokens); }
      }
      return sessionFrom(tokens);
    },

    /** Fresh tokens now. Null only when the sign-in has ended. */
    refreshNow: () => refresh(),

    /** Emails a code to this address (signing it up the first time). */
    async sendCode(rawEmail) {
      const email = String(rawEmail ?? '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address');
      const { body } = await post('start', { email });
      pending = { email: body.email, flow: body.flow, session: body.session };
    },

    pendingEmail: () => pending?.email ?? '',

    async verifyCode(rawCode) {
      if (!pending) throw new Error('Start again with your email address');
      const code = String(rawCode ?? '').replace(/\D/g, '');
      if (code.length < 6) throw new Error('Enter the 6-digit code from the email');
      let result;
      try {
        result = await post('verify', { ...pending, code });
      } catch (err) {
        if (err.session) pending.session = err.session; // a wrong code: try again with the new session
        throw err;
      }
      if (result.status === 202) {
        // Email confirmed but not signed in (rare): one more code finishes it.
        pending = { email: result.body.email, flow: result.body.flow, session: result.body.session };
        const err = new Error(result.body.message);
        err.code = 'NeedsSecondCode';
        throw err;
      }
      keep(result.body);
      checked = true;
      pending = null;
      channel?.postMessage('signed-in');
      emit('SIGNED_IN');
    },

    async resend() {
      if (!pending) throw new Error('Start again with your email address');
      return this.sendCode(pending.email);
    },

    cancel() { pending = null; },

    async signOut() {
      tokens = null;
      pending = null;
      checked = true;
      try { localStorage.removeItem(OLD_STORE); } catch { /* private mode */ }
      await post('signout').catch(() => {});
      channel?.postMessage('signed-out');
      emit('SIGNED_OUT');
    },

    // Email change: Cognito emails a code to the new address; the current one keeps working
    // until the code is entered. The account (and everything in it) stays the same.
    async startEmailChange(rawEmail) {
      const email = String(rawEmail ?? '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address');
      await cognito('UpdateUserAttributes', { AccessToken: await accessToken(), UserAttributes: [{ Name: 'email', Value: email }] });
      return email;
    },
    async resendEmailChangeCode() {
      await cognito('GetUserAttributeVerificationCode', { AccessToken: await accessToken(), AttributeName: 'email' });
    },
    async confirmEmailChange(rawCode) {
      const code = String(rawCode ?? '').replace(/\D/g, '');
      if (code.length < 6) throw new Error('Enter the 6-digit code from the email');
      await cognito('VerifyUserAttribute', { AccessToken: await accessToken(), AttributeName: 'email', Code: code });
      await refresh(); // a new ID token with the new email
    },
  };
}
