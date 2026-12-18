/* Email Outbox Service */

import { prisma } from "../../db/prisma.js";
import { logger } from "../../core/logger.js";
import { isMailConfigured, sendMail } from "./mailer.js";
import { renderEmail } from "./templates.js";

/**
 * Every email the shop sends goes through this outbox — the same list the
 * dashboard's Activity page shows. Flows queue a row (often inside their own
 * transaction, so an email is queued only if what it announces happened);
 * the worker below sends queued rows through ZeptoMail and records how it went.
 *
 *   queued → sending → sent
 *                    ↘ failed → (retried after a growing wait) → sent | failed for good
 *
 * Without a ZeptoMail token nothing is sent and rows stay queued; they go out
 * once the token is set and the server restarts.
 */

const MAX_ATTEMPTS = 5;
const BATCH = 50;
/** Wait before attempt n+1: 1 min, 5 min, 30 min, 2 h. */
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];
/** A row left "sending" this long was cut off by a restart; it is retried. */
const STUCK_MS = 10 * 60_000;

/**
 * Queues one email. `secret` is what the email needs but the outbox must not
 * keep (a password-reset link): it is sent at once from memory, never stored.
 */
export async function queueEmail(db, { type, to, subject, orderId = null, data = {}, secret = null }) {
  if (!to) return null;
  // A row with a secret starts claimed ("sending"), so the worker never picks
  // it up without the secret; the send below is its only chance.
  const claimed = secret && isMailConfigured() ? { status: "sending", nextAttemptAt: new Date() } : {};
  const row = await db.email.create({ data: { type, to, subject, orderId, data, attempts: 0, ...claimed } });
  if (secret) {
    // Not awaited: the response must not take longer when an account exists.
    deliver(row, secret).catch((err) => logger.error({ err, emailId: row.id }, "Email send failed"));
  } else {
    soon();
  }
  return row;
}

/* --------------------------------------------------------------- Worker -- */

let timer = null;
let running = null;

/**
 * Sends the outbox shortly. Queued rows are often inside a transaction that
 * has not committed yet; the short wait lets it, and the minute sweep catches
 * anything this misses.
 */
function soon() {
  if (!isMailConfigured() || timer) return;
  timer = setTimeout(() => {
    timer = null;
    deliverQueued().catch((err) => logger.error({ err }, "Email delivery failed"));
  }, 1500);
  timer.unref?.();
}

/** Claims a row so only one worker sends it. */
async function claim(id, from) {
  const { count } = await prisma.email.updateMany({ where: { id, status: from }, data: { status: "sending", nextAttemptAt: new Date() } });
  return count === 1;
}

/** Sends one row it has claimed, or claims it itself, and records the outcome. */
async function deliver(row, secret = null) {
  if (!isMailConfigured()) return false;
  if (row.status !== "sending" && !(await claim(row.id, row.status))) return false;
  const attempts = (row.attempts ?? 0) + 1;
  try {
    const email = await renderEmail(row, secret);
    const providerId = await sendMail({ to: row.to, ...email });
    await prisma.email.update({ where: { id: row.id }, data: { status: "sent", sentAt: new Date(), attempts, providerId, error: null, nextAttemptAt: null } });
    return true;
  } catch (err) {
    const final = err.permanent || attempts >= MAX_ATTEMPTS;
    await prisma.email.update({
      where: { id: row.id },
      data: {
        status: "failed",
        attempts: final ? MAX_ATTEMPTS : attempts,
        error: String(err.message).slice(0, 500),
        nextAttemptAt: final ? null : new Date(Date.now() + BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)]),
      },
    });
    logger.warn({ emailId: row.id, type: row.type, attempts, final, reason: err.message }, "Email not sent");
    return false;
  }
}

/**
 * Sends what is due: queued rows, and failed ones whose wait is over. Run by
 * the server's sweep and shortly after anything is queued. One run at a time.
 * Returns how many went out.
 */
export function deliverQueued() {
  if (!isMailConfigured()) return Promise.resolve(0);
  running ??= (async () => {
    let sent = 0;
    try {
      const now = new Date();
      await prisma.email.updateMany({
        where: { status: "sending", nextAttemptAt: { lt: new Date(now.getTime() - STUCK_MS) } },
        data: { status: "failed", nextAttemptAt: now },
      });
      // A bounded number of batches per run; the next sweep takes the rest.
      for (let round = 0; round < 20; round += 1) {
        const due = await prisma.email.findMany({
          where: {
            OR: [
              { status: "queued" },
              { status: "failed", nextAttemptAt: { lte: new Date() } },
            ],
          },
          orderBy: { createdAt: "asc" },
          take: BATCH,
        });
        if (!due.length) break;
        // A failed row is retried only while it has attempts left (its
        // nextAttemptAt is cleared when it runs out, so it is not picked).
        for (const row of due) if (await deliver(row)) sent += 1;
        if (due.length < BATCH) break;
      }
    } finally {
      running = null;
    }
    return sent;
  })();
  return running;
}

/** Puts a failed email back in the queue, from the dashboard. */
export async function retryEmail(id) {
  const { count } = await prisma.email.updateMany({ where: { id, status: "failed" }, data: { status: "queued", attempts: 0, error: null, nextAttemptAt: null } });
  if (count) soon();
  return count === 1;
}

/* ----------------------------------------------------------------- Reads -- */

function present(e) {
  return {
    id: e.id, type: e.type, to: e.to, subject: e.subject, orderId: e.orderId, data: e.data, status: e.status, createdAt: e.createdAt,
    sentAt: e.sentAt ?? null, attempts: e.attempts ?? 0, error: e.error ?? null,
  };
}

export async function listEmails({ orderId } = {}) {
  const rows = await prisma.email.findMany({ where: orderId ? { orderId } : {}, orderBy: { createdAt: "desc" }, take: 2000 });
  return rows.map(present);
}

/** Whether the dashboard should say email is connected. */
export const mailerStatus = () => ({ connected: isMailConfigured() });
