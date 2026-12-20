import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSessionRoutes } from '../src/lib/session.mjs';
import { createApi } from '../src/lib/api.mjs';
import { createMemoryRepo, fakeVerify } from './helpers.mjs';

// A stand-in for Cognito: accounts by email, codes are always 123456.
function fakeCognito() {
  const users = new Map(); // email -> { confirmed }
  const calls = [];
  const err = (name, message = name) => Object.assign(new Error(message), { name });
  const result = (email) => ({ AuthenticationResult: { IdToken: `id-${email}`, AccessToken: `at-${email}`, RefreshToken: `rt-${email}`, ExpiresIn: 3600 } });
  return {
    calls, users,
    async call(action, input) {
      calls.push(action);
      switch (action) {
        case 'SignUp': if (users.has(input.Username)) throw err('UsernameExistsException'); users.set(input.Username, { confirmed: false }); return {};
        case 'ResendConfirmationCode': return {};
        case 'ConfirmSignUp': if (input.ConfirmationCode !== '123456') throw err('CodeMismatchException'); users.get(input.Username).confirmed = true; return { Session: 'confirm-session' };
        case 'InitiateAuth':
          if (input.AuthFlow === 'REFRESH_TOKEN_AUTH') {
            if (!String(input.AuthParameters.REFRESH_TOKEN).startsWith('rt-')) throw err('NotAuthorizedException', 'Invalid Refresh Token');
            const { RefreshToken, ...rest } = result(input.AuthParameters.REFRESH_TOKEN.slice(3)).AuthenticationResult;
            return { AuthenticationResult: rest };
          }
          if (input.Session) return result(input.AuthParameters.USERNAME);
          if (!users.get(input.AuthParameters.USERNAME)?.confirmed) throw err('UserNotConfirmedException');
          return { ChallengeName: 'EMAIL_OTP', Session: 'otp-session' };
        case 'RespondToAuthChallenge':
          if (input.ChallengeResponses.EMAIL_OTP_CODE !== '123456') return { Session: 'otp-session-2' };
          return result(input.ChallengeResponses.USERNAME);
        case 'RevokeToken': return {};
        default: throw new Error(`unexpected ${action}`);
      }
    },
  };
}

function setup() {
  const cognito = fakeCognito();
  const handler = createApi({ repo: createMemoryRepo(), verify: fakeVerify, session: createSessionRoutes({ cognito, clientId: 'c', days: 90 }) });
  const post = async (path, body, cookie) => {
    const res = await handler({ requestContext: { http: { method: 'POST' } }, rawPath: path, headers: {}, cookies: cookie ? [cookie] : undefined, body: body ? JSON.stringify(body) : undefined });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, cookies: res.cookies ?? [] };
  };
  return { cognito, post };
}

test('a new address signs up, enters the code, and gets a 90-day HttpOnly cookie', async () => {
  const { post } = setup();
  const start = await post('/api/auth/start', { email: ' New@Example.com ' });
  assert.deepEqual(start.body, { email: 'new@example.com', flow: 'signup' });
  const bad = await post('/api/auth/verify', { email: 'new@example.com', code: '000000', flow: 'signup' });
  assert.equal(bad.status, 400);
  const ok = await post('/api/auth/verify', { email: 'new@example.com', code: '123 456', flow: 'signup' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { idToken: 'id-new@example.com', accessToken: 'at-new@example.com', expiresIn: 3600 });
  assert.ok(!JSON.stringify(ok.body).includes('rt-'), 'the refresh token never reaches the page');
  const [cookie] = ok.cookies;
  assert.match(cookie, /^wf_session=rt-new@example\.com;/);
  for (const part of ['Path=/api/auth', 'Max-Age=7776000', 'HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(cookie.includes(part), part);
});

test('a returning address gets a sign-in code; a wrong code can be retried', async () => {
  const { post, cognito } = setup();
  cognito.users.set('mike@example.com', { confirmed: true });
  const start = await post('/auth/start', { email: 'mike@example.com' });
  assert.deepEqual(start.body, { email: 'mike@example.com', flow: 'signin', session: 'otp-session' });
  const wrong = await post('/auth/verify', { email: 'mike@example.com', code: '111111', flow: 'signin', session: 'otp-session' });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.session, 'otp-session-2');
  const right = await post('/auth/verify', { email: 'mike@example.com', code: '123456', flow: 'signin', session: wrong.body.session });
  assert.equal(right.status, 200);
  assert.match(right.cookies[0], /^wf_session=rt-mike@example\.com;/);
});

test('an address that signed up but never confirmed gets the sign-up code again', async () => {
  const { post, cognito } = setup();
  cognito.users.set('half@example.com', { confirmed: false });
  assert.deepEqual((await post('/auth/start', { email: 'half@example.com' })).body, { email: 'half@example.com', flow: 'signup' });
  assert.ok(cognito.calls.includes('ResendConfirmationCode'));
});

test('refresh uses the cookie; no cookie or an ended sign-in is 401 and clears it', async () => {
  const { post } = setup();
  const r = await post('/api/auth/refresh', {}, 'wf_session=rt-mike@example.com');
  assert.equal(r.status, 200);
  assert.equal(r.body.idToken, 'id-mike@example.com');
  assert.deepEqual(r.cookies, []);
  const none = await post('/api/auth/refresh', {});
  assert.equal(none.status, 401);
  assert.match(none.cookies[0], /Max-Age=0/);
  const ended = await post('/api/auth/refresh', {}, 'wf_session=revoked');
  assert.equal(ended.status, 401);
  assert.match(ended.cookies[0], /Max-Age=0/);
});

test('a device signed in before cookies moves its stored refresh token into the cookie', async () => {
  const { post } = setup();
  const r = await post('/api/auth/refresh', { refreshToken: 'rt-old@example.com' });
  assert.equal(r.status, 200);
  assert.match(r.cookies[0], /^wf_session=rt-old@example\.com;.*HttpOnly/);
});

test('sign out revokes and clears the cookie', async () => {
  const { post, cognito } = setup();
  const r = await post('/api/auth/signout', {}, 'wf_session=rt-mike@example.com');
  assert.equal(r.status, 204);
  assert.match(r.cookies[0], /Max-Age=0/);
  assert.ok(cognito.calls.includes('RevokeToken'));
});

test('the rest of the API still needs an ID token, with or without /api in front', async () => {
  const handler = createApi({ repo: createMemoryRepo(), verify: fakeVerify });
  const get = (path, auth) => handler({ requestContext: { http: { method: 'GET' } }, rawPath: path, headers: auth ? { authorization: auth } : {} });
  assert.equal((await get('/api/me')).statusCode, 401);
  assert.equal((await get('/api/me', 'Bearer mike|mike@example.com')).statusCode, 200);
  assert.equal((await get('/me', 'Bearer mike|mike@example.com')).statusCode, 200);
});

test('the browser extension signs in without a cookie and refreshes with its own token', async () => {
  const { createSessionRoutes } = await import('../src/lib/session.mjs');
  const calls = [];
  const cognito = { call: async (action, input) => {
    calls.push(action);
    if (action === 'InitiateAuth' && input.AuthFlow === 'REFRESH_TOKEN_AUTH') {
      if (input.AuthParameters.REFRESH_TOKEN !== 'rt-1') throw Object.assign(new Error('x'), { name: 'NotAuthorizedException', message: 'Refresh Token has expired' });
      return { AuthenticationResult: { IdToken: 'id-2', AccessToken: 'ac-2', ExpiresIn: 3600 } };
    }
    if (action === 'RespondToAuthChallenge') return { AuthenticationResult: { IdToken: 'id-1', AccessToken: 'ac-1', RefreshToken: 'rt-1', ExpiresIn: 3600 } };
    return {};
  } };
  const s = createSessionRoutes({ cognito, clientId: 'c' });
  const v = await s.verify({ client: 'extension', email: 'a@b.co', code: '123456', flow: 'signin', session: 'S' });
  assert.equal(v.body.refreshToken, 'rt-1');
  assert.equal(v.cookies, undefined);
  const r = await s.refresh({ client: 'extension', refreshToken: 'rt-1' }, { headers: {} });
  assert.deepEqual([r.status, r.body.idToken, r.cookies], [200, 'id-2', undefined]);
  assert.equal((await s.refresh({ client: 'extension', refreshToken: 'old' }, { headers: {} })).status, 401);
  const out = await s.signout({ client: 'extension', refreshToken: 'rt-1' }, { headers: {} });
  assert.deepEqual([out.status, out.cookies, calls.at(-1)], [204, undefined, 'RevokeToken']);
  // The website still gets the cookie, not the token.
  const w = await s.verify({ email: 'a@b.co', code: '123456', flow: 'signin', session: 'S' });
  assert.equal(w.body.refreshToken, undefined);
  assert.match(w.cookies[0], /^wf_session=rt-1;/);
});
