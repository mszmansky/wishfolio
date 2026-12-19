import { buildCognitoMessage } from '../lib/email.mjs';

// Cognito "custom message" trigger: the sign-up and sign-in code emails in Wishfolio's style.
export const handler = async (event) => {
  const m = buildCognitoMessage(event.triggerSource, { codeParameter: event.request?.codeParameter ?? '{####}' });
  event.response.emailSubject = m.subject;
  event.response.emailMessage = m.html;
  return event;
};
