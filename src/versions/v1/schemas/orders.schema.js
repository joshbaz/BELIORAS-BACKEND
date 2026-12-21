/* Order Schemas */

import { z } from "zod";

const email = z.string().trim().toLowerCase().email("Enter a valid email address.").max(200);

/**
 * `POST /checkout`. Only what the shopper chose: the server prices every line
 * from the catalogue, so a price in this body would be ignored — it is not
 * accepted at all. `expectedTotal` is the total the shopper was shown; if the
 * server's differs, the order is refused rather than charged.
 */
export const checkoutSchema = z
  .object({
    email,
    name: z.string().trim().min(1, "Enter your name.").max(200),
    phone: z.string().trim().max(40).nullable().optional(),
    items: z
      .array(
        z
          .object({
            productId: z.string().trim().min(1).max(80),
            quantity: z.number().int().positive().max(20),
            size: z.string().trim().max(60).nullable().optional(),
            color: z.string().trim().max(80).nullable().optional(),
          })
          .strict(),
      )
      .min(1, "Your bag is empty.")
      .max(50),
    couponCode: z.string().trim().max(60).nullable().optional(),
    country: z.string().trim().min(1, "Choose the delivery country.").max(80),
    shippingAddress: z.string().trim().min(1, "Enter the delivery address.").max(500),
    expectedTotal: z.number().nonnegative().optional(),
  })
  .strict();

export const simulatePaymentSchema = z
  .object({ method: z.enum(["card", "paypal"]).default("card"), email: email.optional() })
  .strict();

export const startPaymentSchema = z.object({ email: email.optional() }).strict();

export const confirmPaymentSchema = z
  .object({ sessionId: z.string().trim().max(200).optional(), email: email.optional() })
  .strict();

export const cancelSchema = z.object({ reason: z.string().trim().max(500).nullable().optional(), email: email.optional() }).strict();

export const statusSchema = z
  .object({
    status: z.string().trim().min(1),
    trackingRef: z.string().trim().max(120).nullable().optional(),
    carrier: z.string().trim().max(80).nullable().optional(),
  })
  .strict();

export const refundSchema = z
  .object({
    lines: z.array(z.object({ index: z.number().int().nonnegative(), quantity: z.number().int().nonnegative() }).strict()).max(100).default([]),
    includeShipping: z.boolean().default(false),
    amount: z.number().nonnegative().nullable().optional(),
    reason: z.string().trim().max(500).default(""),
    restock: z.boolean().default(false),
  })
  .strict();

export const couponSchema = z
  .object({
    code: z.string().trim().min(1, "Give the coupon a code.").max(40),
    type: z.enum(["percent", "fixed", "free_shipping"], { message: "Choose what the coupon gives." }),
    value: z.number().nonnegative().default(0),
    minOrderValue: z.number().nonnegative().default(0),
    maxDiscount: z.number().positive().nullable().optional(),
    maxUses: z.number().int().positive("Total uses must be a whole number, 1 or more — or blank for no limit.").nullable().optional(),
    maxUsesPerCustomer: z.number().int().positive("Uses per customer must be a whole number, 1 or more — or blank for no limit.").nullable().optional(),
    expiresAt: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).nullable().optional(),
    active: z.boolean().optional(),
    description: z.string().max(500).optional(),
  })
  .strict();

export const couponPatchSchema = couponSchema.partial().strict();

export const validateCouponSchema = z
  .object({ code: z.string().trim().min(1).max(60), subtotal: z.number().nonnegative().default(0), email: email.optional() })
  .strict();

/**
 * Settings › Product page: the trust lines under Add to bag and the policy
 * rows (plain text with **bold** and "- " bullets; never rendered as HTML).
 * Loose on purpose: a key added by a newer dashboard is kept, not refused,
 * so it cannot block every settings save until the server catches up.
 */
const policyText = (label) => z.string().max(4000, `Keep the ${label} text to 4000 characters.`).optional();
const productPageSchema = z
  .object({
    trust: z
      .array(
        z.object({
          icon: z.enum(["globe", "return", "shield", "truck", "star"], { message: "Choose one of the trust icons." }),
          text: z.string().trim().max(60, "Keep each trust line to 60 characters."),
        }),
      )
      .max(4, "Up to 4 trust lines.")
      .optional(),
    shipping: policyText("Shipping"),
    preOrder: policyText("Pre-Order"),
    returns: policyText("Return & Refund"),
    responsible: policyText("Responsible Production"),
    show: z.record(z.string().max(40), z.boolean()).optional(),
    // Dashboard › Product page: every row under Add to bag, in display order
    // (client docs/14 §9a). Ids are stable; added rows get "row-…".
    rows: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(40),
          kind: z.enum(["shipping", "returns", "text"], { message: "Choose what the row shows." }),
          title: z.string().trim().max(40, "Keep each row title to 40 characters."),
          icon: z.enum(["info", "card", "truck", "return", "globe", "clock", "gift", "heart", "sparkles", "shield", "leaf"], { message: "Choose one of the row icons." }),
          text: z.string().max(4000, "Keep each row's text to 4000 characters."),
          show: z.boolean(),
        }),
      )
      .max(10, "Up to 10 rows.")
      .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, "Each row needs its own id.")
      .optional(),
  })
  .loose();

/** Dashboard › Bella: the shopping assistant (client docs/15 §1). Public: nothing in it is private. */
const assistantSchema = z.object({
  enabled: z.boolean(),
  name: z.string().trim().min(1, "Give the assistant a name.").max(24, "Keep the name to 24 characters."),
  greeting: z.string().trim().max(240, "Keep the greeting to 240 characters."),
  tone: z.enum(["playful", "balanced", "straight"], { message: "Choose a tone." }),
  chips: z.array(z.string().trim().min(1).max(40, "Keep each suggestion to 40 characters.")).max(6, "Up to 6 suggestions."),
});

/** `PATCH /settings`: whole sections, merged key by key. */
export const settingsPatchSchema = z
  .record(z.string().max(60), z.unknown())
  .superRefine((patch, ctx) => {
    for (const [key, schema] of [["productPage", productPageSchema], ["assistant", assistantSchema]]) {
      if (patch[key] === undefined) continue;
      const result = schema.safeParse(patch[key]);
      for (const issue of result.error?.issues ?? []) ctx.addIssue({ ...issue, path: [key, ...issue.path] });
    }
  });
