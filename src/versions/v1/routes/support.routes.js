/* Customer Care Routes */

import { Router } from "express";
import { z } from "zod";
import { validateWithReason as validate } from "../../../middlewares/validate.js";
import { createGlobalLimiter } from "../../../middlewares/rateLimit.js";
import * as support from "../../../features/support/support.service.js";
import { requestMeta } from "../../../features/audit/audit.js";
import { authenticate } from "../middlewares/authenticate.js";
import { requireBoundary } from "../middlewares/boundary.js";
import { requireAccess } from "../middlewares/requireAccess.js";

/**
 * Customer Care (client docs/16): customers ask for a person from Bella's
 * chat; the team works the requests in Dashboard › Customer Care. Reading
 * needs view on the `support` section, every change needs edit.
 */

const required = (label) => `Please add your ${label}.`;

const requestSchema = z
  .object({
    name: z.string().trim().min(1, required("name")).max(80),
    email: z.string().trim().toLowerCase().email("Please enter a valid email address.").max(160),
    orderNumber: z.string().trim().max(40).optional(),
    message: z.string().trim().min(1, required("message")).max(2000, "Please keep your message to 2000 characters."),
    transcript: z
      .array(
        z
          .object({
            role: z.enum(["customer", "assistant"]),
            name: z.string().trim().max(40),
            text: z.string().trim().max(1000),
          })
          .strict(),
      )
      .max(20)
      .default([]),
    page: z.string().trim().max(200).optional(),
    source: z.enum(["bella", "contact"]).default("bella"),
  })
  .strict();

const updateSchema = z
  .object({
    status: z.enum(support.STATUSES, { message: "That is not a status a request can have." }).optional(),
    assigneeId: z.string().max(40).nullable().optional(),
  })
  .strict()
  .refine((b) => b.status !== undefined || b.assigneeId !== undefined, "Send a status or someone to handle it.");

const bodySchema = (label) => z.object({ body: z.string().trim().min(1, `Write the ${label} first.`).max(5000) }).strict();
const escalateSchema = z.object({ note: z.string().trim().min(1, "Say why this needs management.").max(5000) }).strict();
const listQuery = z.object({ status: z.string().max(20).optional(), q: z.string().max(100).optional() });

// Public: a handful a quarter of an hour per address is plenty for a person.
const limiter = createGlobalLimiter({ limit: 10, windowMs: 15 * 60_000 });

export const publicSupport = Router();
publicSupport.post("/support/requests", limiter, validate(requestSchema), async (req, res) => {
  res.status(201).json({ data: await support.createRequest(req.body) });
});

export const adminSupport = Router();
const staffIn = [authenticate, requireBoundary];
const mayRead = requireAccess("support:view");
const mayEdit = requireAccess("support:edit");
const meta = (req) => requestMeta(req);

// Express 5's req.query can't be replaced, so the filters are parsed here.
adminSupport.get("/support/requests", ...staffIn, mayRead, async (req, res) => {
  const { status, q } = listQuery.parse(req.query);
  res.json({ data: await support.listRequests({ status, q }) });
});
adminSupport.get("/support/requests/:id", ...staffIn, mayRead, async (req, res) => {
  res.json({ data: await support.getRequest(req.params.id) });
});
adminSupport.patch("/support/requests/:id", ...staffIn, mayEdit, validate(updateSchema), async (req, res) => {
  res.json({ data: await support.updateRequest(req.params.id, req.body, req.user, meta(req)) });
});
adminSupport.post("/support/requests/:id/replies", ...staffIn, mayEdit, validate(bodySchema("reply")), async (req, res) => {
  res.status(201).json({ data: await support.replyToRequest(req.params.id, req.body, req.user, meta(req)) });
});
adminSupport.post("/support/requests/:id/notes", ...staffIn, mayEdit, validate(bodySchema("note")), async (req, res) => {
  res.status(201).json({ data: await support.addNote(req.params.id, req.body, req.user, meta(req)) });
});
adminSupport.post("/support/requests/:id/escalate", ...staffIn, mayEdit, validate(escalateSchema), async (req, res) => {
  res.json({ data: await support.escalateRequest(req.params.id, req.body, req.user, meta(req)) });
});
