import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { cognitoIssuer, createCognitoVerifier } from '../src/lib/auth.mjs';

const region = 'us-east-2';
const userPoolId = 'us-east-2_test';
const clientId = 'client123';

async function keys() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  return { privateKey, jwks: createLocalJWKSet({ keys: [jwk] }) };
}
const token = (privateKey, claims = {}, exp = '1h') => new SignJWT({ token_use: 'id', email: 'mike@example.com', email_verified: true, ...claims })
  .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject('sub-1').setIssuer(cognitoIssuer(region, userPoolId))
  .setAudience(clientId).setIssuedAt().setExpirationTime(exp).sign(privateKey);

test('a good token passes; an expired or tampered one is 401', async () => {
  const { privateKey, jwks } = await keys();
  const verify = createCognitoVerifier({ region, userPoolId, clientId, jwks });
  assert.deepEqual(await verify(`Bearer ${await token(privateKey)}`), { sub: 'sub-1', email: 'mike@example.com' });
  await assert.rejects(verify(`Bearer ${await token(privateKey, {}, '-1m')}`), (e) => e.status === 401);
  const other = await keys();
  await assert.rejects(verify(`Bearer ${await token(other.privateKey)}`), (e) => e.status === 401);
  await assert.rejects(verify('Bearer not.a.token'), (e) => e.status === 401);
  await assert.rejects(verify(undefined), (e) => e.status === 401);
});

test('trouble fetching Cognito\'s keys is a 503, not a sign-out', async () => {
  const { privateKey } = await keys();
  const failing = async () => { const e = new Error('request timed out'); e.code = 'ERR_JWKS_TIMEOUT'; throw e; };
  const verify = createCognitoVerifier({ region, userPoolId, clientId, jwks: failing });
  const orig = console.error; console.error = () => {};
  try {
    await assert.rejects(verify(`Bearer ${await token(privateKey)}`), (e) => e.status === 503);
  } finally { console.error = orig; }
});
