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

const money = (n) => (n === undefined || n === null ? null : `$${Number(n).toFixed(Number.isInteger(Number(n)) ? 0 : 2)}`);
const longDay = (d) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : null);

function santaFacts({ budget, theme, eventDate }) {
  const rows = [
    money(budget) && ['Spending limit', money(budget)],
    theme && ['Theme', theme],
    longDay(eventDate) && ['Exchange', longDay(eventDate)],
  ].filter(Boolean);
  return {
    html: rows.length ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 16px;font-size:15px">${rows.map(([k, val]) => `<tr><td style="padding:2px 14px 2px 0;color:#5C6B63">${k}</td><td style="padding:2px 0;font-weight:700">${esc(val)}</td></tr>`).join('')}</table>` : '',
    text: rows.map(([k, val]) => `${k}: ${val}`).join('\n'),
  };
}

/** Invites someone to join a Secret Santa. */
export function buildSantaInvite({ fromName, title, budget, theme, eventDate, joinUrl }) {
  const facts = santaFacts({ budget, theme, eventDate });
  return {
    subject: `${fromName} invited you to the Secret Santa "${title}"`,
    text: `${fromName} invited you to the Secret Santa "${title}" on ${APP}.\n\n${facts.text ? `${facts.text}\n\n` : ''}Join here: ${joinUrl}\n\nOnce everyone has joined, names are drawn and you'll get an email telling you who you're buying for.`,
    html: layout({
      heading: "You're invited to a Secret Santa",
      inner: p(`<b>${esc(fromName)}</b> invited you to <b>${esc(title)}</b>.`) + facts.html
        + button(joinUrl, 'Join the Secret Santa')
        + p("Once everyone has joined, names are drawn and you'll get an email telling you who you're buying for."),
      footer: "If you weren't expecting this, you can ignore this email.",
    }),
  };
}

/** Tells one person who they're Secret Santa for. Sent to that person only. */
export function buildSantaMatch({ title, giverName, recipientName, wish, budget, theme, eventDate, url, redraw = false }) {
  const facts = santaFacts({ budget, theme, eventDate });
  return {
    subject: `${redraw ? 'New draw: ' : ''}You're Secret Santa for ${recipientName}`,
    text: `Hi ${giverName},\n\n${redraw ? `Names for "${title}" were drawn again. ` : ''}In "${title}" you're Secret Santa for ${recipientName}.\n\n`
      + `${wish ? `${recipientName} would like: ${wish}\n\n` : ''}${facts.text ? `${facts.text}\n\n` : ''}See it any time: ${url}\n\nKeep it a secret!`,
    html: layout({
      heading: `You're Secret Santa for ${esc(recipientName)}`,
      inner: p(`Hi ${esc(giverName)},`)
        + (redraw ? p(`Names for <b>${esc(title)}</b> were drawn again, so this replaces any earlier email.`) : '')
        + p(`In <b>${esc(title)}</b> you're buying a gift for:`)
        + `<p style="margin:0 0 16px;font:600 28px Georgia,'Times New Roman',serif;color:#0E3B2E">${esc(recipientName)}</p>`
        + (wish ? p(`<b>${esc(recipientName)} would like:</b> ${esc(wish)}`) : '')
        + facts.html
        + button(url, 'Open in Wishfolio')
        + p('Keep it a secret!'),
      footer: 'Only you were sent this. Nobody else, not even the organizer, can see who you drew.',
    }),
  };
}

/** A fixed test message, to check that Wishfolio's email reaches an address. */
export function buildTestEmail({ to, sentAt, appUrl }) {
  const when = new Date(sentAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Detroit' });
  return {
    subject: 'Wishfolio test email',
    text: `This is a test email from ${APP}, sent to ${to} on ${when} (Eastern).\n\nIf you're reading this, Wishfolio's sign-in codes and invitations can reach this address.${appUrl ? `\n\n${appUrl}` : ''}`,
    html: layout({
      heading: 'Test email',
      inner: p(`This is a test email from ${APP}, sent to <b>${esc(to)}</b> on ${esc(when)} (Eastern).`)
        + p("If you're reading this, Wishfolio's sign-in codes and invitations can reach this address.")
        + (appUrl ? button(appUrl, 'Open Wishfolio') : ''),
      footer: 'You received this because someone sent a Wishfolio test email to this address.',
    }),
  };
}
