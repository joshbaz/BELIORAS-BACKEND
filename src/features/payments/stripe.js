/* Stripe */

import Stripe from "stripe";
import { env } from "../../config/index.js";
import { round2 } from "../orders/pricing.js";

/**
 * Everything that talks to Stripe. The shopper pays on a Stripe Checkout page
 * (card, Apple Pay, Google Pay, PayPal, Klarna — whatever is switched on in the
 * Stripe dashboard), so card details never reach Belioras. Stripe then tells
 * the server through its webhook, and the return page asks too, so an order is
 * confirmed even when one of the two is late. Refunds go back through Stripe.
 *
 * Amounts: Belioras keeps euros (129.9); Stripe takes cents (12990).
 */

const cents = (eur) => Math.round(Number(eur) * 100);
const euros = (c) => round2((Number(c) || 0) / 100);

/** Whether Stripe takes payments here. */
export const isStripeConfigured = () => Boolean(env.STRIPE_SECRET_KEY);

/** Test keys start sk_test_; the storefront says "test mode" while they are in use. */
export const stripeTestMode = () => String(env.STRIPE_SECRET_KEY ?? "").startsWith("sk_test_");

let client = null;
function stripe() {
  if (!isStripeConfigured()) throw new Error("Stripe is not connected: set STRIPE_SECRET_KEY.");
  client ??= new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: "Belioras" } });
  return client;
}

const site = (path) => `${env.CLIENT_ORIGIN.replace(/\/$/, "")}${path}`;

/**
 * A Checkout Session for an unpaid order, for exactly the total the server
 * priced. One line per piece would have to repeat the coupon and VAT maths in
 * Stripe's terms; the order and its invoice already itemise it, so Stripe
 * shows the order as one line with the pieces in its description.
 */
export async function createCheckoutSession(order, { expiresAt }) {
  const items = (Array.isArray(order.items) ? order.items : []).map((i) => `${i.quantity ?? 1} × ${i.name}`).join(", ");
  const ref = encodeURIComponent(order.id);
  return stripe().checkout.sessions.create(
    {
      mode: "payment",
      customer_email: order.email,
      client_reference_id: order.id,
      metadata: { orderId: order.id },
      payment_intent_data: {
        metadata: { orderId: order.id },
        description: `Belioras order ${order.id}`,
      },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "eur",
            unit_amount: cents(order.total),
            product_data: { name: `Belioras order ${order.id}`, ...(items ? { description: items.slice(0, 500) } : {}) },
          },
        },
      ],
      // Stripe requires at least 30 minutes; the server's sweep expires it
      // sooner when the order's hold on its pieces lapses.
      expires_at: Math.floor(expiresAt.getTime() / 1000),
      success_url: site(`/checkout/return?order=${ref}&session_id={CHECKOUT_SESSION_ID}`),
      cancel_url: site(`/checkout/return?order=${ref}&cancelled=1`),
      locale: "auto",
    },
  );
}

/** How the shopper paid, as Transactions shows it: only brand and last four, never a card number. */
function methodOf(details) {
  if (!details) return { type: "card" };
  if (details.type === "card") {
    const c = details.card ?? {};
    const card = { brand: c.brand ?? null, last4: c.last4 ?? null };
    if (c.wallet?.type === "apple_pay") return { type: "apple_pay", ...card };
    if (c.wallet?.type === "google_pay") return { type: "google_pay", ...card };
    return { type: "card", ...card };
  }
  return { type: details.type };
}

/**
 * What a Checkout Session says about its payment.
 * @returns {{ orderId: string|null, status: "paid"|"unpaid"|"failed"|"expired", paymentIntentId: string|null, amount: number, fee: number|null, method: object|null }}
 */
export async function readSession(sessionId) {
  const s = await stripe().checkout.sessions.retrieve(sessionId, { expand: ["payment_intent.latest_charge.balance_transaction"] });
  const pi = typeof s.payment_intent === "object" ? s.payment_intent : null;
  const charge = pi && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
  const balance = charge && typeof charge.balance_transaction === "object" ? charge.balance_transaction : null;
  const status =
    s.payment_status === "paid" ? "paid" : s.status === "expired" ? "expired" : pi?.status === "requires_payment_method" && pi?.last_payment_error ? "failed" : "unpaid";
  return {
    id: s.id,
    orderId: s.metadata?.orderId ?? s.client_reference_id ?? null,
    status,
    open: s.status === "open",
    url: s.url ?? null,
    paymentIntentId: pi?.id ?? (typeof s.payment_intent === "string" ? s.payment_intent : null),
    amount: euros(s.amount_total),
    fee: balance ? euros(balance.fee) : null,
    method: methodOf(charge?.payment_method_details),
  };
}

/**
 * Closes an open session so it can no longer be paid. Returns what it found:
 * "expired" (closed now or already), or "complete" when the shopper paid first.
 */
export async function expireSession(sessionId) {
  try {
    await stripe().checkout.sessions.expire(sessionId);
    return "expired";
  } catch (err) {
    const s = await stripe().checkout.sessions.retrieve(sessionId);
    if (s.status === "complete") return "complete";
    if (s.status === "expired") return "expired";
    throw err;
  }
}

/**
 * Gives money back on a payment. `key` makes it safe to repeat: the same key
 * returns the same refund, so a retry after a failure never refunds twice.
 */
export async function refundPayment({ paymentIntentId, amount, reason, key }) {
  const r = await stripe().refunds.create(
    { payment_intent: paymentIntentId, amount: cents(amount), ...(reason ? { metadata: { reason: String(reason).slice(0, 450) } } : {}) },
    { idempotencyKey: key },
  );
  if (r.status === "failed" || r.status === "canceled") throw new Error(`Stripe could not make the refund (${r.failure_reason ?? r.status}).`);
  return { id: r.id, status: r.status };
}

/** A webhook request, checked against the signing secret; throws when it was not sent by Stripe. */
export function verifyWebhook(rawBody, signature) {
  if (!env.STRIPE_WEBHOOK_SECRET) throw new Error("STRIPE_WEBHOOK_SECRET is not set.");
  return stripe().webhooks.constructEvent(rawBody, signature, env.STRIPE_WEBHOOK_SECRET);
}
