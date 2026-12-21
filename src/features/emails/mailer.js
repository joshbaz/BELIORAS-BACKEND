/* Mailer: ZeptoMail */

import { env } from "../../config/index.js";

/**
 * Sends one email through ZeptoMail's HTTPS API, the same way Artistry360
 * does: HTTPS rather than SMTP, so it works on hosts that block the SMTP
 * ports. Nothing else in the server talks to ZeptoMail; the outbox worker
 * (`delivery.js`) calls `sendMail` for each queued email.
 */

const TIMEOUT_MS = 30_000;

/** Whether email can go out here. Never in tests, whatever .env says. */
export const isMailConfigured = () => Boolean(env.ZEPTOMAIL_TOKEN) && env.NODE_ENV !== "test";

/** "Belioras <info@…>" or a bare address → { name, address }. */
export function parseAddress(value) {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value ?? "");
  return m ? { name: m[1].trim(), address: m[2].trim() } : { name: "", address: String(value ?? "").trim() };
}

// The token is shown with its "Zoho-enczapikey " prefix in some screens and without it in others.
const auth = () => (/^zoho-enczapikey\s/i.test(env.ZEPTOMAIL_TOKEN) ? env.ZEPTOMAIL_TOKEN : `Zoho-enczapikey ${env.ZEPTOMAIL_TOKEN}`);

/** ZeptoMail's reason for a refusal, without the request's content (it holds a shopper's email). */
function refusal(status, body) {
  const e = body?.error;
  const detail = e?.details?.map((d) => [d.code, d.message, d.target].filter(Boolean).join(" ")).join("; ");
  const error = new Error(`ZeptoMail refused the email (${status}): ${[e?.code, e?.message, detail].filter(Boolean).join(" · ") || "no reason given"}`);
  error.status = status;
  // 4xx other than rate limiting will fail the same way again; 5xx and 429 may not.
  error.permanent = status >= 400 && status < 500 && status !== 429;
  return error;
}

/**
 * Send one email. Throws on failure so the caller can retry it.
 * @param {{ to: string, subject: string, html: string, text: string, replyTo?: string, from?: string }} email
 *   `from` overrides MAIL_FROM (Customer Care writes from the support
 *   address); it must be on a domain verified in the Mail Agent.
 * @returns {Promise<string>} ZeptoMail's request id
 */
export async function sendMail({ to, subject, html, text, replyTo, from }) {
  if (!isMailConfigured()) throw new Error("Email is not connected: set ZEPTOMAIL_TOKEN.");
  const sender = parseAddress(from || env.MAIL_FROM);
  const reply = replyTo ? parseAddress(replyTo) : null;
  const response = await fetch(env.ZEPTOMAIL_API_URL, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: auth() },
    body: JSON.stringify({
      from: { address: sender.address, ...(sender.name ? { name: sender.name } : {}) },
      to: [{ email_address: { address: to } }],
      subject,
      htmlbody: html,
      textbody: text,
      ...(reply?.address ? { reply_to: [{ address: reply.address, ...(reply.name ? { name: reply.name } : {}) }] } : {}),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw refusal(response.status, body);
  return body?.request_id ?? "";
}
