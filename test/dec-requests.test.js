/* December 2026 Client Request Tests */

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { api, teardown, uniqueEmail } from "./helpers.js";
import { SEED_SIZES } from "../src/features/sizes/seed.js";

/**
 * The server side of the December 2026 dashboard changes (client docs/14 §9a
 * and §11, docs/15 §1 and §3, docs/16 permission): the size list's order,
 * the product page's rows, Bella's settings, and the two new sections a role
 * can be given.
 */

const PASSWORD = "Temporary123";
const SIZES = "/api/v1/admin/taxonomy/sizes";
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

async function resetSizes() {
  const { prisma } = await import("../src/db/prisma.js");
  await prisma.size.deleteMany();
  for (const row of SEED_SIZES) await prisma.size.create({ data: row });
}

before(async () => {
  agent = await api();
  const { prisma } = await import("../src/db/prisma.js");
  await prisma.setting.deleteMany();
  await resetSizes();
  admin = await signIn("super-admin");
});

after(async () => {
  const { prisma } = await import("../src/db/prisma.js");
  await resetSizes();
  await prisma.setting.deleteMany();
  await prisma.role.deleteMany({ where: { id: { startsWith: "care-desk" } } });
  const ids = (await prisma.user.findMany({ where: { email: { in: created } }, select: { id: true } })).map((u) => u.id);
  await prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await teardown();
});

describe("size list order", () => {
  it("stores a new order and both reads return it", async () => {
    const ids = SEED_SIZES.map((s) => s.id).reverse();
    const res = await agent.put(`${SIZES}/order`).set("Authorization", admin).send({ ids });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map((s) => s.id), ids);

    const shop = await agent.get("/api/v1/storefront/taxonomy/sizes");
    assert.deepEqual(shop.body.data.map((s) => s.id), ids);
    const staff = await agent.get(SIZES).set("Authorization", admin);
    assert.deepEqual(staff.body.data.map((s) => s.id), ids);
  });

  it("puts a size created later at the end", async () => {
    const before = (await agent.get(SIZES).set("Authorization", admin)).body.data.map((s) => s.id);
    const added = await agent.post(SIZES).set("Authorization", admin).send({ name: "Order Probe" });
    const after = (await agent.get(SIZES).set("Authorization", admin)).body.data.map((s) => s.id);
    assert.deepEqual(after, [...before, added.body.data.id]);
    await agent.delete(`${SIZES}/${added.body.data.id}`).set("Authorization", admin);
  });

  it("refuses a list that leaves one out, repeats one or names an unknown one", async () => {
    const ids = SEED_SIZES.map((s) => s.id);
    for (const bad of [ids.slice(1), [...ids, ids[0]], [...ids.slice(1), "no-such-size"]]) {
      const res = await agent.put(`${SIZES}/order`).set("Authorization", admin).send({ ids: bad });
      assert.equal(res.status, 422, JSON.stringify(bad));
    }
  });

  it("needs edit on Sizes", async () => {
    const finance = await signIn("finance");
    const res = await agent.put(`${SIZES}/order`).set("Authorization", finance).send({ ids: SEED_SIZES.map((s) => s.id) });
    assert.equal(res.status, 403);
  });
});

describe("product page rows", () => {
  it("returns the rows, built from the older texts for settings saved before them", async () => {
    const { prisma } = await import("../src/db/prisma.js");
    const settings = (await agent.get("/api/v1/admin/settings").set("Authorization", admin)).body.data;
    const { rows: _rows, ...older } = settings.productPage;
    await prisma.setting.update({
      where: { id: "store" },
      data: { value: { ...settings, productPage: { ...older, responsible: "Made with care.", show: { responsible: false } } } },
    });

    const res = await agent.get("/api/v1/storefront/settings");
    const rows = res.body.data.productPage.rows;
    assert.deepEqual(rows.map((r) => r.id), ["shipping", "preOrder", "returns", "responsible"]);
    const responsible = rows.find((r) => r.id === "responsible");
    assert.equal(responsible.text, "Made with care.");
    assert.equal(responsible.show, false);
  });

  it("stores rows as sent and in order", async () => {
    const current = (await agent.get("/api/v1/admin/settings").set("Authorization", admin)).body.data.productPage;
    const rows = [
      { id: "row-pay1", kind: "text", title: "Payment", icon: "card", text: "Card, PayPal or Klarna.", show: true },
      ...current.rows.filter((r) => r.id !== "preOrder"),
    ];
    const res = await agent.patch("/api/v1/admin/settings").set("Authorization", admin).send({ productPage: { ...current, rows } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.productPage.rows.map((r) => r.id), rows.map((r) => r.id));
  });

  it("refuses a row it can't show", async () => {
    const current = (await agent.get("/api/v1/admin/settings").set("Authorization", admin)).body.data.productPage;
    const rows = [{ id: "row-x", kind: "video", title: "x", icon: "card", text: "", show: true }];
    const res = await agent.patch("/api/v1/admin/settings").set("Authorization", admin).send({ productPage: { ...current, rows } });
    assert.equal(res.status, 400);
  });
});

describe("Bella's settings", () => {
  it("are returned to the shop with her defaults", async () => {
    const res = await agent.get("/api/v1/storefront/settings");
    assert.equal(res.body.data.assistant.name, "Bella");
    assert.equal(res.body.data.assistant.enabled, true);
  });

  it("save and come back", async () => {
    const assistant = { enabled: true, name: "Bella", greeting: "Hello there.", tone: "playful", chips: ["Delivery times"] };
    const res = await agent.patch("/api/v1/admin/settings").set("Authorization", admin).send({ assistant });
    assert.equal(res.status, 200);
    const shop = await agent.get("/api/v1/storefront/settings");
    assert.equal(shop.body.data.assistant.greeting, "Hello there.");
    assert.equal(shop.body.data.assistant.tone, "playful");
  });

  it("refuse a tone or name the shop doesn't have", async () => {
    for (const assistant of [
      { enabled: true, name: "Bella", greeting: "", tone: "rude", chips: [] },
      { enabled: true, name: "", greeting: "", tone: "balanced", chips: [] },
    ]) {
      const res = await agent.patch("/api/v1/admin/settings").set("Authorization", admin).send({ assistant });
      assert.equal(res.status, 400);
    }
  });
});

describe("Customer Care and Bella as role sections", () => {
  it("keeps support and assistant on a saved role", async () => {
    const res = await agent
      .post("/api/v1/admin/roles")
      .set("Authorization", admin)
      .send({ name: "Care desk", permissions: { support: "edit", assistant: "view" } });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.permissions.support, "edit");
    assert.equal(res.body.data.permissions.assistant, "view");
  });

  it("gives the shipped Customer support role Customer Care", async () => {
    const roles = (await agent.get("/api/v1/admin/roles").set("Authorization", admin)).body.data;
    assert.equal(roles.find((r) => r.id === "support").permissions.support, "edit");
  });
});
