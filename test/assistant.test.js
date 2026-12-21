/* Bella's Question Log Tests */

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { api, teardown, uniqueEmail } from "./helpers.js";

/** Client docs/15 §2: what shoppers ask Bella, kept without anything that identifies them. */

const PASSWORD = "Temporary123";
const PUBLIC = "/api/v1/storefront/assistant/questions";
const ADMIN = "/api/v1/admin/assistant/questions";
const created = [];
let agent;
let admin;

async function signIn(role) {
  const { prisma } = await import("../src/db/prisma.js");
  const bcrypt = (await import("bcryptjs")).default;
  const email = uniqueEmail(role);
  created.push(email);
  await prisma.user.create({ data: { realm: "staff", name: `Test ${role}`, email, role, passwordHash: bcrypt.hashSync(PASSWORD, 10), mustChangePassword: false } });
  const res = await agent.post("/api/v1/admin/auth/login").send({ email, password: PASSWORD });
  return `Bearer ${res.body.data.accessToken}`;
}

before(async () => {
  agent = await api();
  const { prisma } = await import("../src/db/prisma.js");
  await prisma.assistantQuestion.deleteMany();
  admin = await signIn("super-admin");
});

after(async () => {
  const { prisma } = await import("../src/db/prisma.js");
  await prisma.assistantQuestion.deleteMany();
  const ids = (await prisma.user.findMany({ where: { email: { in: created } }, select: { id: true } })).map((u) => u.id);
  await prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await teardown();
});

describe("Bella's question log", () => {
  it("takes a question from the shop without signing in, and staff see it newest first", async () => {
    assert.equal((await agent.post(PUBLIC).send({ text: "Do you ship to Austria?", answered: true })).status, 201);
    assert.equal((await agent.post(PUBLIC).send({ text: "  Can I pay in instalments?  ", answered: false })).status, 201);

    const res = await agent.get(ADMIN).set("Authorization", admin);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.slice(0, 2).map((q) => [q.text, q.answered]), [
      ["Can I pay in instalments?", false],
      ["Do you ship to Austria?", true],
    ]);
  });

  it("keeps only the words, the outcome and the time", async () => {
    const { prisma } = await import("../src/db/prisma.js");
    const row = await prisma.assistantQuestion.findFirst({ orderBy: { createdAt: "desc" } });
    assert.deepEqual(Object.keys(row).sort(), ["answered", "createdAt", "id", "text"]);
  });

  it("cuts a long question to 200 characters and refuses an empty one or extra fields", async () => {
    const long = await agent.post(PUBLIC).send({ text: "a".repeat(500), answered: false });
    assert.equal(long.status, 201);
    assert.equal(long.body.data.text.length, 200);
    assert.equal((await agent.post(PUBLIC).send({ text: "   ", answered: false })).status, 400);
    assert.equal((await agent.post(PUBLIC).send({ text: "Hi", answered: false, email: "a@b.c" })).status, 400);
  });

  it("keeps the newest 200", async () => {
    const { prisma } = await import("../src/db/prisma.js");
    const { KEEP } = await import("../src/features/assistant/questions.service.js");
    await prisma.assistantQuestion.deleteMany();
    const old = Date.now() - 60 * 60_000;
    await prisma.assistantQuestion.createMany({
      data: Array.from({ length: KEEP + 5 }, (_, i) => ({ text: `old ${i}`, answered: true, createdAt: new Date(old + i * 1000) })),
    });
    await agent.post(PUBLIC).send({ text: "newest", answered: true });
    assert.equal(await prisma.assistantQuestion.count(), KEEP);
    const list = (await agent.get(ADMIN).set("Authorization", admin)).body.data;
    assert.equal(list[0].text, "newest");
    assert.equal(list.some((q) => q.text === "old 0"), false, "the oldest went first");
  });

  it("lets staff with edit delete one, and says so after", async () => {
    const id = (await agent.get(ADMIN).set("Authorization", admin)).body.data[0].id;
    assert.equal((await agent.delete(`${ADMIN}/${id}`).set("Authorization", admin)).status, 204);
    assert.equal((await agent.delete(`${ADMIN}/${id}`).set("Authorization", admin)).status, 404);
    assert.equal((await agent.delete(`${ADMIN}/not-an-id`).set("Authorization", admin)).status, 404);
  });

  it("is closed to roles without Bella", async () => {
    const content = await signIn("content");
    assert.equal((await agent.get(ADMIN).set("Authorization", content)).status, 403);
    const id = (await agent.get(ADMIN).set("Authorization", admin)).body.data[0].id;
    assert.equal((await agent.delete(`${ADMIN}/${id}`).set("Authorization", content)).status, 403);
  });
});
