import { createApi } from '../lib/api.mjs';
import { createCognitoVerifier } from '../lib/auth.mjs';
import { createSesMailer } from '../lib/mailer.mjs';
import { createDynamoRepo } from '../lib/repo.mjs';
import { createLinkReader } from '../lib/link-reader.mjs';
import { createS3Files } from '../lib/files.mjs';
import { createSessionRoutes } from '../lib/session.mjs';
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import * as idp from '@aws-sdk/client-cognito-identity-provider';

// Cognito's public sign-in calls, by name ("SignUp" → SignUpCommand).
const cognitoClient = new CognitoIdentityProviderClient({});
const cognito = { call: (action, input) => cognitoClient.send(new idp[`${action}Command`](input)) };

const env = process.env;

export const handler = createApi({
  repo: createDynamoRepo({ tableName: env.TABLE_NAME }),
  verify: createCognitoVerifier({ region: env.AWS_REGION, userPoolId: env.COGNITO_USER_POOL_ID, clientId: env.COGNITO_CLIENT_ID }),
  mailer: createSesMailer({ from: env.SENDER_EMAIL, configurationSet: env.SES_CONFIGURATION_SET }),
  appUrl: env.APP_URL,
  devOrigin: env.DEV_ORIGIN,
  readLink: createLinkReader(),
  files: env.FILES_BUCKET ? createS3Files({ bucket: env.FILES_BUCKET }) : undefined,
  session: createSessionRoutes({ cognito, clientId: env.COGNITO_CLIENT_ID, days: Number(env.STAY_SIGNED_IN_DAYS) || 90 }),
});
