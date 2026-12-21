/* Customer Care Tests */

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { api, teardown, uniqueEmail } from "./helpers.js";

/** Client docs/16: the human handover from Bella and the contact page, and the team's inbox. */

const PASSWORD = "Temporary123";
const PUBLIC = "/api/v1/storefront/support/requests";
const ADMIN = "/api/v1/admin/support/requests";
const ORDER_ID = "ORD-9901";
const created = [];
let agent;
let admin;
let adminUser;
let care;

async function signIn(role, name = `Test ${role}`) {
  const { prisma } = await import("../src/db/prisma.js");
  const bcrypt = (await import("bcryptjs")).default;
  const email = uniqueEmail(role);
  created.push(email);
  const user = await prisma.user.create({ data: { realm: "staff", name, email, role, passwordHash: bcrypt.hashSync(PASSWORD, 10), mustChangePassword: false } });
  const res = await agent.post("/api/v1/admin/auth/login").send({ email, password: PASSWORD });
  return { bearer: `Bearer ${res.body.data.accessToken}`, user };
}

const emailsFor = async (requestId) => {
  const { prisma } = await import("../src/db/prisma.js");
  const rows = await prisma.email.findMany({ where: { type: { startsWith: "support-" } } });
  return rows.filter((e) => e.data?.requestId === requestId);
};

async function newRequest(extra = {}) {
  const res = await agent.post(PUBLIC).send({
    name: "Ada Lovelace",
    email: "ada@example.com",
    message: "My dress hasn't arrived.",
    transcript: [
      { role: "customer", name: "Customer", text: "Where is my order?" },
      { role: "assistant", name: "Bella", text: "Let me pass you to Customer Care." },
    ],
    page: "/account/orders",
    source: "bella",
    ...extra,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.id;
}

before(async () => {
  agent = await api();
  const { prisma } = await import("../src/db/prisma.js");
  await prisma.supportRequest.deleteMany();
  await prisma.order.deleteMany({ where: { id: ORDER_ID } });
  await prisma.order.create({
    data: { id: ORDER_ID, email: "ada@example.com", items: [], subtotal: 0, discount: 0, shipping: 0, tax: 0, total: 0, status: "to-ship", creditNotes: [] },
  });
  ({ bearer: admin, user: adminUser } = await signIn("super-admin", "Ines Admin"));
  ({ bearer: care } = await signIn("support", "Carla Care"));
});

after(async () => {
  const { prisma } = await import("../src/db/prisma.js");
  await prisma.supportRequest.deleteMany();
  await prisma.order.deleteMany({ where: { id: ORDER_ID } });
  await prisma.counter.deleteMany({ where: { id: { startsWith: "support-reminder:" } } });
  const ids = (await prisma.user.findMany({ where: { email: { in: created } }, select: { id: true } })).map((u) => u.id);
  await prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await teardown();
});

describe("a customer asking for a person", () => {
  it("is stored as pending, links the order, emails support and acknowledges the customer", async () => {
    const id = await newRequest({ orderNumber: "#ord 9901" });
    const res = await agent.get(`${ADMIN}/${id}`).set("Authorization", care);
    assert.equal(res.status, 200);
    const r = res.body.data;
    assert.equal(r.status, "pending");
    assert.equal(r.orderId, ORDER_ID);
    assert.equal(r.transcript.length, 2);
    assert.deepEqual([r.replies, r.notes, r.assignee], [[], [], null]);

    const emails = await emailsFor(id);
    assert.deepEqual(emails.map((e) => e.type).sort(), ["support-ack", "support-new"]);
    assert.equal(emails.find((e) => e.type === "support-new").to, "support@belioras.com");
    assert.equal(emails.find((e) => e.type === "support-ack").to, "ada@example.com");
  });

  it("refuses a request without a name, a valid email or a message, or with extra fields", async () => {
    for (const body of [
      { name: "", email: "a@example.com", message: "hi" },
      { name: "A", email: "nope", message: "hi" },
      { name: "A", email: "a@example.com", message: "  " },
      { name: "A", email: "a@example.com", message: "hi", phone: "123" },
    ]) {
      assert.equal((await agent.post(PUBLIC).send(body)).status, 400, JSON.stringify(body));
    }
  });
});

describe("the team's inbox", () => {
  it("lists newest first without the long parts, filtered by status and search", async () => {
    await newRequest({ name: "Grace Hopper", email: "grace@example.com" });
    const list = (await agent.get(ADMIN).set("Authorization", care)).body.data;
    assert.equal(list[0].name, "Grace Hopper");
    assert.equal(list[0].transcript, undefined);
    assert.equal((await agent.get(`${ADMIN}?q=grace`).set("Authorization", care)).body.data.every((r) => r.email === "grace@example.com"), true);
    assert.equal((await agent.get(`${ADMIN}?status=resolved`).set("Authorization", care)).body.data.length, 0);
  });

  it("taking a request makes it yours and being handled", async () => {
    const id = await newRequest();
    const res = await agent.patch(`${ADMIN}/${id}`).set("Authorization", admin).send({ status: "handling", assigneeId: adminUser.id });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, "handling");
    assert.deepEqual(res.body.data.assignee, { id: adminUser.id, name: "Ines Admin" });
  });

  it("a reply is emailed to the customer, kept, and moves a pending request on", async () => {
    const id = await newRequest();
    const res = await agent.post(`${ADMIN}/${id}/replies`).set("Authorization", care).send({ body: "It ships tomorrow." });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.status, "handling");
    assert.equal(res.body.data.replies[0].body, "It ships tomorrow.");
    assert.equal(res.body.data.replies[0].author.name, "Carla Care");
    const reply = (await emailsFor(id)).find((e) => e.type === "support-reply");
    assert.equal(reply.to, "ada@example.com");
    assert.equal(reply.data.replyId, res.body.data.replies[0].id);
  });

  it("a note stays internal", async () => {
    const id = await newRequest();
    const res = await agent.post(`${ADMIN}/${id}/notes`).set("Authorization", care).send({ body: "Called the courier." });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.notes[0].body, "Called the courier.");
    assert.equal((await emailsFor(id)).some((e) => e.type === "support-reply" || e.type === "support-escalation"), false);
  });

  it("escalating sends management the request and marks it escalated", async () => {
    const id = await newRequest();
    const res = await agent.post(`${ADMIN}/${id}/escalate`).set("Authorization", care).send({ note: "Wants a refund over the limit." });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, "escalated");
    assert.equal(res.body.data.notes.at(-1).escalation, true);
    const mail = (await emailsFor(id)).find((e) => e.type === "support-escalation");
    assert.equal(mail.to, "info@belioras.com");
  });

  it("resolving and reopening are recorded in the activity log", async () => {
    const { prisma } = await import("../src/db/prisma.js");
    const id = await newRequest();
    assert.equal((await agent.patch(`${ADMIN}/${id}`).set("Authorization", care).send({ status: "resolved" })).body.data.status, "resolved");
    assert.equal((await agent.patch(`${ADMIN}/${id}`).set("Authorization", care).send({ status: "pending" })).body.data.status, "pending");
    const logged = await prisma.auditLog.findMany({ where: { action: "SUPPORT_STATUS" } });
    assert.ok(logged.some((l) => l.meta?.id === id && l.meta?.to === "resolved"));
  });

  it("refuses an unknown status, an empty change, a suspended assignee and a missing request", async () => {
    const { prisma } = await import("../src/db/prisma.js");
    const id = await newRequest();
    assert.equal((await agent.patch(`${ADMIN}/${id}`).set("Authorization", care).send({ status: "lost" })).status, 400);
    assert.equal((await agent.patch(`${ADMIN}/${id}`).set("Authorization", care).send({})).status, 400);
    const { user } = await signIn("support", "Away Colleague");
    await prisma.user.update({ where: { id: user.id }, data: { status: "suspended" } });
    assert.equal((await agent.patch(`${ADMIN}/${id}`).set("Authorization", care).send({ assigneeId: user.id })).status, 422);
    assert.equal((await agent.get(`${ADMIN}/0123456789abcdef01234567`).set("Authorization", care)).status, 404);
    assert.equal((await agent.get(`${ADMIN}/nope`).set("Authorization", care)).status, 404);
  });

  it("is closed to roles without Customer Care", async () => {
    const { bearer: content } = await signIn("content");
    const id = await newRequest();
    assert.equal((await agent.get(ADMIN).set("Authorization", content)).status, 403);
    assert.equal((await agent.post(`${ADMIN}/${id}/replies`).set("Authorization", content).send({ body: "x" })).status, 403);
  });
});

describe("the daily reminder", () => {
  it("lists requests pending over a day, once a day, from 9:00 Berlin time", async () => {
    const { prisma } = await import("../src/db/prisma.js");
    const { remindPending } = await import("../src/features/support/support.service.js");
    await prisma.counter.deleteMany({ where: { id: { startsWith: "support-reminder:" } } });
    // Tomorrow, at 06:30 UTC (07:30 or 08:30 in Berlin: too early) and 09:30 UTC (after 9:00 there).
    const day = new Date(Date.now() + 24 * 60 * 60_000).toISOString().slice(0, 10);
    const early = new Date(`${day}T06:30:00Z`);
    const morning = new Date(`${day}T09:30:00Z`);
    const id = await newRequest({ name: "Old Request" });
    await prisma.supportRequest.update({ where: { id }, data: { createdAt: new Date(morning.getTime() - 2 * 24 * 60 * 60_000) } });

    assert.equal(await remindPending(early), 0);
    assert.ok((await remindPending(morning)) >= 1);
    assert.equal(await remindPending(morning), 0, "not twice in one day");
  });
});
