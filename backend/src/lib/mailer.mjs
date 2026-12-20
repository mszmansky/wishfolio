// Sends email through Amazon SES (v2 API).

import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';

export function createSesMailer({ from, configurationSet, client = new SESv2Client({}) }) {
  return {
    async send({ to, subject, html, text, replyTo }) {
      const out = await client.send(new SendEmailCommand({
        FromEmailAddress: `Wishfolio <${from}>`,
        Destination: { ToAddresses: Array.isArray(to) ? to : [to] },
        ReplyToAddresses: replyTo ? [replyTo] : undefined,
        ConfigurationSetName: configurationSet || undefined,
        Content: {
          Simple: {
            Subject: { Data: subject, Charset: 'UTF-8' },
            Body: { Html: { Data: html, Charset: 'UTF-8' }, ...(text ? { Text: { Data: text, Charset: 'UTF-8' } } : {}) },
          },
        },
      }));
      return { messageId: out?.MessageId ?? null };
    },
  };
}
