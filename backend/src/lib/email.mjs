// Emails in Wishfolio's look: deep green and gold, a cream card.

export const APP = 'Wishfolio';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function layout({ heading, inner, footer }) {
  return `<!doctype html><html><body style="margin:0;background:#0E3B2E;padding:32px 12px;font-family:Helvetica,Arial,sans-serif;color:#1B2A24">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px">
<tr><td style="padding:0 4px 18px;font:800 26px Georgia,'Times New Roman',serif;color:#F2C14E">${APP}</td></tr>
<tr><td style="background:#FBF6EA;border-radius:16px;padding:28px 28px 20px;font-size:16px;line-height:1.5">
<h1 style="margin:0 0 14px;font:600 24px Georgia,'Times New Roman',serif;color:#1B2A24">${heading}</h1>
${inner}
</td></tr>
<tr><td style="padding:16px 4px;font-size:13px;line-height:1.5;color:#CFE3D9">${footer}</td></tr>
</table></td></tr></table></body></html>`;
}

const p = (t) => `<p style="margin:0 0 14px">${t}</p>`;
const button = (href, label) => `<p style="margin:6px 0 18px"><a href="${esc(href)}" style="display:inline-block;background:#0E3B2E;color:#FBF6EA;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">${esc(label)}</a></p>`;

/**
 * Cognito "custom message" emails. Sign-up and sign-in both send a one-time code; everything
 * else Cognito might send gets the same plain code email.
 */
export function buildCognitoMessage(triggerSource, { codeParameter = '{####}' } = {}) {
  const code = `<p style="margin:0 0 14px"><span style="display:inline-block;font:700 28px/1.2 'Courier New',Courier,monospace;letter-spacing:6px;background:#fff;border:1px solid #EAE3D2;border-radius:10px;padding:10px 16px">${codeParameter}</span></p>`;
  if (triggerSource === 'CustomMessage_UpdateUserAttribute' || triggerSource === 'CustomMessage_VerifyUserAttribute') {
    return {
      subject: `Confirm your new ${APP} email`,
      html: layout({
        heading: 'Confirm your new email',
        inner: p(`Enter this code in ${APP} to make this your sign-in email:`) + code + p('Until you do, keep signing in with your current address.'),
        footer: "If you didn't ask to change your email, you can ignore this email.",
      }),
    };
  }
  const subject = `Your ${APP} code`;
  const intro = triggerSource === 'CustomMessage_SignUp' || triggerSource === 'CustomMessage_ResendCode'
    ? `Welcome to ${APP}! Enter this code to finish signing in:`
    : `Enter this code to sign in to ${APP}:`;
  return {
    subject,
    html: layout({
      heading: 'Your sign-in code',
      inner: p(intro) + code + p('The code works for a few minutes. After you sign in, this device stays signed in for 90 days.'),
      footer: "If you didn't try to sign in, you can ignore this email.",
    }),
  };
}

/** Tells someone they were added as a co-owner of a list. */
export function buildCoOwnerInvite({ fromName, title, appUrl }) {
  const subject = `${fromName} added you to "${title}" on ${APP}`;
  const text = `${fromName} added you as a co-owner of the gift list "${title}" on ${APP}.\n\n`
    + `Sign in with this email address to see and edit it${appUrl ? `: ${appUrl}` : '.'}\n\n`
    + "As an owner you won't see which gifts have been reserved, so the surprise is kept.";
  return {
    subject,
    text,
    html: layout({
      heading: "You're a co-owner",
      inner: p(`<b>${esc(fromName)}</b> added you as a co-owner of the gift list <b>${esc(title)}</b>.`)
        + p('Sign in with this email address to add and edit gifts.')
        + (appUrl ? button(appUrl, `Open ${APP}`) : '')
        + p("As an owner you won't see which gifts have been reserved, so the surprise is kept."),
      footer: "If you weren't expecting this, you can ignore this email.",
    }),
  };
}
