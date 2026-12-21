/* Customer Care Service */

import { randomBytes } from "node:crypto";
import { prisma } from "../../db/prisma.js";
import { ApiError } from "../../core/ApiError.js";
import { audit } from "../audit/audit.js";
import { queueEmail } from "../emails/emails.service.js";
import { getStoreSettings } from "../settings/settings.service.js";
import { inTransaction, lock } from "../orders/counters.js";

/**
 * Customer Care: when Bella can't help, or a customer asks for a person, the
 * request comes here with their details and the conversation so far (client
 * docs/16). Support is emailed, the customer gets an acknowledgement, and the
 * team works it in the dashboard — Pending → Being handled → Resolved — or
 * escalates it to management. Nobody watches the chat live; replies go by
 * email from the support address.
 *
 * Every write runs in a transaction behind a per-request lock, so two
 * colleagues acting on one request at once take turns instead of one quietly
 * overwriting the other's reply or note.
 */

export const STATUSES = ["pending", "handling", "resolved", "escalated"];

const newId = () => randomBytes(6).toString("hex");
const isObjectId = (id) => /^[0-9a-f]{24}$/i.test(String(id ?? ""));

/** The store's two mailboxes: client care, and management for escalations. */
export async function mailboxes() {
  const settings = await getStoreSettings();
  return { support: settings.contact?.support || "support@belioras.com", management: settings.contact?.general || "info@belioras.com" };
}

/** What a customer typed as their order number ("#ord 1001", "1001") → the order's id, if there is one. */
async function findOrderId(orderNumber) {
  const raw = String(orderNumber ?? "").replace(/[#\s]/g, "").toUpperCase();
  if (!raw) return null;
  const candidates = [...new Set([raw, /^\d+$/.test(raw) ? `ORD-${raw}` : null, raw.replace(/^ORD(?=\d)/, "ORD-")].filter(Boolean))];
  const order = await prisma.order.findFirst({ where: { id: { in: candidates } }, select: { id: true } });
  return order?.id ?? null;
}

/** Names for assignees, read when shown so a renamed colleague shows their new name. */
async function namesFor(ids) {
  const wanted = [...new Set(ids.filter(isObjectId))];
  if (!wanted.length) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, email: true } });
  return new Map(users.map((u) => [u.id, u.name || u.email]));
}

function present(r, names, { full = true } = {}) {
  const base = {
    id: r.id,
    source: r.source,
    status: r.status,
    name: r.name,
    email: r.email,
    orderNumber: r.orderNumber ?? null,
    orderId: r.orderId ?? null,
    subject: r.subject ?? null,
    message: r.message,
    page: r.page ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    assignee: r.assigneeId ? { id: r.assigneeId, name: names.get(r.assigneeId) ?? "A former colleague" } : null,
  };
  if (!full) return { ...base, replyCount: (r.replies ?? []).length };
  return { ...base, transcript: r.transcript ?? [], replies: r.replies ?? [], notes: r.notes ?? [] };
}

async function presentOne(r) {
  return present(r, await namesFor([r.assigneeId]));
}

/* ------------------------------------------------------------ Customers -- */

/**
 * A request from the chat or the contact page: stored as pending, support is
 * emailed with everything and a link to it, and the customer is told it
 * arrived. Answers with what the customer may see of it.
 */
export async function createRequest({ name, email, orderNumber, message, transcript = [], page, source, subject }) {
  const orderId = await findOrderId(orderNumber);
  const { support } = await mailboxes();
  const request = await inTransaction(async (tx) => {
    const row = await tx.supportRequest.create({
      data: {
        source,
        status: "pending",
        name,
        email,
        orderNumber: orderNumber || null,
        orderId,
        subject: subject || null,
        message,
        page: page || null,
        transcript,
        replies: [],
        notes: [],
        assigneeId: null,
      },
    });
    await queueEmail(tx, { type: "support-new", to: support, subject: `New customer request: ${name}`, data: { requestId: row.id } });
    await queueEmail(tx, {
      type: "support-ack",
      to: email,
      subject: "We have your message — Belioras Customer Care",
      data: { requestId: row.id },
    });
    return row;
  });
  return { id: request.id, status: request.status, createdAt: request.createdAt };
}

/* ----------------------------------------------------------------- Team -- */

export async function listRequests({ status, q } = {}) {
  const text = String(q ?? "").trim();
  const where = {
    ...(STATUSES.includes(status) ? { status } : {}),
    ...(text
      ? {
          OR: [
            { name: { contains: text, mode: "insensitive" } },
            { email: { contains: text, mode: "insensitive" } },
            { orderNumber: { contains: text, mode: "insensitive" } },
            { orderId: { contains: text, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const rows = await prisma.supportRequest.findMany({ where, orderBy: { createdAt: "desc" }, take: 1000 });
  const names = await namesFor(rows.map((r) => r.assigneeId));
  return rows.map((r) => present(r, names, { full: false }));
}

async function find(id, db = prisma) {
  const row = isObjectId(id) ? await db.supportRequest.findUnique({ where: { id } }) : null;
  if (!row) throw new ApiError("That request no longer exists.", 404);
  return row;
}

export async function getRequest(id) {
  return presentOne(await find(id));
}

/** Runs one change to a request with it locked, and answers with the request as it now is. */
async function change(id, work) {
  const updated = await inTransaction(async (tx) => {
    await lock(tx, `support:${id}`);
    const row = await find(id, tx);
    return work(tx, row);
  });
  return presentOne(updated);
}

const author = (actor) => ({ id: actor.id, name: actor.name || actor.email });

/** Moves a request along, and/or gives it to someone on the team. */
export async function updateRequest(id, { status, assigneeId }, actor, meta = {}) {
  let assignee;
  if (assigneeId !== undefined && assigneeId !== null) {
    const user = isObjectId(assigneeId) ? await prisma.user.findUnique({ where: { id: assigneeId } }) : null;
    if (!user || user.realm !== "staff" || user.status === "suspended") throw new ApiError("Choose someone on the team to handle it.", 422);
    assignee = user;
  }
  const before = await find(id);
  const result = await change(id, (tx) =>
    tx.supportRequest.update({
      where: { id },
      data: {
        ...(status ? { status } : {}),
        ...(assigneeId !== undefined ? { assigneeId: assignee?.id ?? null } : {}),
      },
    }),
  );

  const taking = status === "handling" && assignee?.id === actor.id;
  const action = taking
    ? "SUPPORT_TAKE"
    : status && status !== before.status
      ? "SUPPORT_STATUS"
      : assigneeId !== undefined
        ? "SUPPORT_ASSIGN"
        : null;
  if (action) {
    await audit(actor.id, "staff", action, { ...meta, meta: { id, name: before.name, from: before.status, to: status ?? before.status, assignee: assignee?.name ?? null } });
  }
  return result;
}

/** Answers the customer by email, from the support address, and keeps the reply on the request. */
export async function replyToRequest(id, { body }, actor, meta = {}) {
  const reply = { id: newId(), body, author: author(actor), createdAt: new Date().toISOString() };
  const result = await change(id, async (tx, row) => {
    const updated = await tx.supportRequest.update({
      where: { id },
      data: {
        replies: [...(row.replies ?? []), reply],
        ...(row.status === "pending" ? { status: "handling" } : {}),
        ...(row.assigneeId ? {} : { assigneeId: actor.id }),
      },
    });
    await queueEmail(tx, {
      type: "support-reply",
      to: row.email,
      subject: row.subject ? `Re: ${row.subject}` : "Your message to Belioras Customer Care",
      data: { requestId: id, replyId: reply.id },
    });
    return updated;
  });
  await audit(actor.id, "staff", "SUPPORT_REPLY", { ...meta, meta: { id, name: result.name } });
  return result;
}

/** An internal note: only the team sees it, nothing is emailed. */
export async function addNote(id, { body }, actor, meta = {}) {
  const note = { id: newId(), body, author: author(actor), createdAt: new Date().toISOString() };
  const result = await change(id, (tx, row) => tx.supportRequest.update({ where: { id }, data: { notes: [...(row.notes ?? []), note] } }));
  await audit(actor.id, "staff", "SUPPORT_NOTE", { ...meta, meta: { id, name: result.name } });
  return result;
}

/** Sends management the whole request with a note on why, and marks it escalated. */
export async function escalateRequest(id, { note }, actor, meta = {}) {
  const { management } = await mailboxes();
  const entry = { id: newId(), body: note, author: author(actor), createdAt: new Date().toISOString(), escalation: true };
  const result = await change(id, async (tx, row) => {
    const updated = await tx.supportRequest.update({ where: { id }, data: { notes: [...(row.notes ?? []), entry], status: "escalated" } });
    await queueEmail(tx, {
      type: "support-escalation",
      to: management,
      subject: `Escalated customer request: ${row.name}`,
      data: { requestId: id, noteId: entry.id },
    });
    return updated;
  });
  await audit(actor.id, "staff", "SUPPORT_ESCALATE", { ...meta, meta: { id, name: result.name } });
  return result;
}

/* ------------------------------------------------------------- Reminder -- */

const BERLIN = "Europe/Berlin";
const REMIND_HOUR = 9;

/**
 * Once a day, from 9:00 Berlin time: emails support the requests still
 * pending after 24 hours. Run by the server's minute sweep; the day is
 * claimed in `Counter` first, so two server instances never both send it.
 * Returns how many requests it listed (0 when it did nothing).
 */
export async function remindPending(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: BERLIN, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  if (Number(parts.hour) < REMIND_HOUR) return 0;
  const day = `support-reminder:${parts.year}-${parts.month}-${parts.day}`;
  try {
    await prisma.counter.create({ data: { id: day, value: 1 } });
  } catch {
    return 0; // Already sent today (or another instance is sending it).
  }
  const stale = await prisma.supportRequest.findMany({
    where: { status: "pending", createdAt: { lt: new Date(now.getTime() - 24 * 60 * 60_000) } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!stale.length) return 0;
  const { support } = await mailboxes();
  await queueEmail(prisma, {
    type: "support-reminder",
    to: support,
    subject: `${stale.length} customer ${stale.length === 1 ? "request is" : "requests are"} still waiting`,
    data: { requestIds: stale.map((r) => r.id) },
  });
  return stale.length;
}
