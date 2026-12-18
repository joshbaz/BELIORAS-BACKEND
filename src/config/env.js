/* Environment Config */

import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(5002),
  // The interface the API listens on. Loopback only by default, so the API
  // (and anything it logs or exposes) is unreachable from other machines on
  // the network. Set HOST=0.0.0.0 only where a proxy or container network in
  // front of it needs to reach it from outside the machine.
  HOST: z.string().min(1).default("127.0.0.1"),
  // How many proxies sit in front of the API, so req.ip (rate limiting, logs)
  // is the shopper's address and not a proxy's. 1 = nginx alone; 2 = Netlify's
  // /api proxy and then nginx, as in production. Too low and every shopper
  // shares the proxy's IP, so one rate-limit bucket locks them all out; too
  // high and a client can pick its own IP with a forged X-Forwarded-For.
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(1),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  JWT_REFRESH_SECRET: z.string().min(32, "JWT_REFRESH_SECRET must be at least 32 characters"),
  ACCESS_TOKEN_TTL: z.string().min(1).default("15m"),
  REFRESH_TOKEN_TTL: z.string().min(1).default("30d"),
  CLIENT_ORIGIN: z.string().url().default("http://localhost:5173"),
  SESSION_CACHE_TTL: z.string().min(1).default("60s"),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
  // Uploads (docs/04-http-api.md). With the ImageKit keys set, photos and
  // videos go to ImageKit's CDN; without them they are written to UPLOAD_DIR
  // and served from /api/uploads, which is fine for development only.
  IMAGEKIT_PRIVATE_KEY: z.string().optional(),
  IMAGEKIT_URL_ENDPOINT: z.string().url().optional(),
  UPLOAD_DIR: z.string().default("uploads"),
  // Stripe (src/features/payments/stripe.js). The secret key (sk_test_… while
  // testing, sk_live_… in production) and the webhook's signing secret
  // (whsec_…). With the key set, checkout pays on Stripe.
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  // The development payment stand-in (POST /checkout/:id/simulate-payment).
  // On by default outside production when Stripe is not connected, and
  // refused in production unless set, because it marks an order paid without
  // any money moving.
  PAYMENTS_SIMULATED: z.enum(["true", "false"]).optional(),
  // How long an unpaid order holds its stock before it lapses and is cancelled.
  ORDER_PAYMENT_TTL_MINUTES: z.coerce.number().int().positive().default(30),
  // Email (src/features/emails/mailer.js) goes through ZeptoMail's HTTPS API:
  // its Send Mail token (ZeptoMail → Mail Agents → SMTP/API → API). Without a
  // token nothing is sent and emails wait in the outbox. Use api.zeptomail.eu
  // (or .in) for an account on that data centre.
  ZEPTOMAIL_TOKEN: z.string().optional(),
  ZEPTOMAIL_API_URL: z.string().url().default("https://api.zeptomail.com/v1.1/email"),
  // The sender, on a domain verified in the Mail Agent, and where replies go
  // (the store's support address from Settings when unset).
  MAIL_FROM: z.string().min(1).default("Belioras <info@belioras.com>"),
  MAIL_REPLY_TO: z.string().optional(),
  RATE_LIMIT_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const messages = parsed.error.issues
    .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    .join("\n");
  console.error(`Invalid environment:\n${messages}\n\nCopy .env.example to .env and fill the values.`);
  process.exit(1);
}

const isProduction = parsed.data.NODE_ENV === "production";

/**
 * Whether the rate limiters actually count.
 *
 * Production only, and `RATE_LIMIT_ENABLED` still gets the final say — so it can
 * be turned off in production deliberately, or left on there when asked.
 *
 * Everywhere else the limiters are off by default because in development every
 * request arrives from `127.0.0.1`, which collapses the whole team onto one
 * bucket. A reload loop, a second laptop on the same checkout, or a script
 * hammering login then locks out *everyone* — including legitimate sign-in, with
 * no way for the person affected to tell that from an attack. The lockout is a
 * worse failure than the one the limiters prevent, and it is self-inflicted.
 *
 * Tests pass `enabled: true` per limiter instead of relying on this, so the
 * limiters are still exercised in CI where there is no shared IP to protect.
 */
const rateLimiting = parsed.data.RATE_LIMIT_ENABLED && isProduction;

export const env = {
  ...parsed.data,
  isProduction,
  isDevelopment: parsed.data.NODE_ENV === "development",
  rateLimiting,
};