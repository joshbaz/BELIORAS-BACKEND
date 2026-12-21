/* Bella (Shopping Assistant) Routes */

import { Router } from "express";
import { z } from "zod";
import { validateWithReason as validate } from "../../../middlewares/validate.js";
import { createGlobalLimiter } from "../../../middlewares/rateLimit.js";
import * as questions from "../../../features/assistant/questions.service.js";
import { requestMeta } from "../../../features/audit/audit.js";
import { authenticate } from "../middlewares/authenticate.js";
import { requireBoundary } from "../middlewares/boundary.js";
import { requireAccess } from "../middlewares/requireAccess.js";

/**
 * The questions shoppers ask Bella (client docs/15 §2). The shop posts each
 * one, fire-and-forget, with no sign-in; Dashboard › Bella › Questions reads
 * and deletes them. Bella's settings live in the store settings.
 */

/** Long questions are cut to 200 characters, not refused: the shop ignores errors. */
const questionSchema = z
  .object({
    text: z.string().trim().min(1, "Send the question.").transform((t) => t.slice(0, 200)),
    answered: z.boolean().default(false),
  })
  .strict();

// Public and unauthenticated, so per address: 30 a minute is far more than a
// person types, and far less than a script would like.
const limiter = createGlobalLimiter({ limit: 30, windowMs: 60_000 });

export const publicAssistant = Router();
publicAssistant.post("/assistant/questions", limiter, validate(questionSchema), async (req, res) => {
  res.status(201).json({ data: await questions.logQuestion(req.body) });
});

export const adminAssistant = Router();
const staffIn = [authenticate, requireBoundary];
adminAssistant.get("/assistant/questions", ...staffIn, requireAccess("assistant:view"), async (req, res) => {
  res.json({ data: await questions.listQuestions() });
});
adminAssistant.delete("/assistant/questions/:id", ...staffIn, requireAccess("assistant:edit"), async (req, res) => {
  await questions.deleteQuestion(req.params.id, req.user, requestMeta(req));
  res.status(204).end();
});
