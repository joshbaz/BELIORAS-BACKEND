/* Bella's Questions Service */

import { prisma } from "../../db/prisma.js";
import { ApiError } from "../../core/ApiError.js";
import { audit } from "../audit/audit.js";

/**
 * What shoppers ask Bella, so the team can see what she couldn't answer and
 * improve the FAQ, the products or her settings (client docs/15 §2).
 *
 * Kept deliberately thin: the words (trimmed to 200 characters), whether she
 * answered, and when. Nothing that identifies the shopper is stored, because
 * the shop tells shoppers only their words are kept.
 */

export const KEEP = 200;

const present = (q) => ({ id: q.id, text: q.text, answered: q.answered, createdAt: q.createdAt });

/** Records one question, then drops all but the newest KEEP. */
export async function logQuestion({ text, answered }) {
  const row = await prisma.assistantQuestion.create({ data: { text, answered } });
  const cutoff = await prisma.assistantQuestion.findFirst({ orderBy: { createdAt: "desc" }, skip: KEEP - 1, select: { createdAt: true } });
  if (cutoff) await prisma.assistantQuestion.deleteMany({ where: { createdAt: { lt: cutoff.createdAt } } });
  return present(row);
}

/** Newest first. */
export async function listQuestions() {
  const rows = await prisma.assistantQuestion.findMany({ orderBy: { createdAt: "desc" }, take: KEEP });
  return rows.map(present);
}

export async function deleteQuestion(id, actor, meta = {}) {
  // A malformed id is a missing row, not a BSON error.
  const row = /^[0-9a-f]{24}$/i.test(String(id)) ? await prisma.assistantQuestion.findUnique({ where: { id } }) : null;
  if (!row) throw new ApiError("That question has already been deleted.", 404);
  await prisma.assistantQuestion.delete({ where: { id } });
  await audit(actor.id, "staff", "ASSISTANT_QUESTION_DELETE", { ...meta, meta: { text: row.text.slice(0, 80) } });
}
