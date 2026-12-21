/* Entry Point */

import "dotenv/config";
import http from "node:http";
import { createApp } from "./app.js";
import { config, env } from "./config/index.js";
import { prisma } from "./db/prisma.js";
import { redis } from "./db/redis.js";
import { logger, redactUrl } from "./core/logger.js";
import { initSocket } from "./sockets/index.js";
import { expireUnpaidOrders } from "./features/orders/orders.service.js";
import { sendDueCampaigns } from "./features/marketing/marketing.service.js";
import { deliverQueued } from "./features/emails/emails.service.js";
import { remindPending } from "./features/support/support.service.js";
import { isMailConfigured } from "./features/emails/mailer.js";

const app = createApp();
const server = http.createServer(app);
initSocket(server);

async function main() {
  // MongoDB
  try {
    await prisma.$connect();
    logger.info({ url: redactUrl(env.DATABASE_URL) }, "MongoDB connected");
  } catch (err) {
    logger.error({ err }, "Could not connect to MongoDB. Is the container running? (docker compose up -d mongodb)");
    process.exit(1);
  }

  // Redis
  try {
    await redis.connect();
    logger.info({ url: redactUrl(env.REDIS_URL) }, "Redis connected");
  } catch (err) {
    logger.warn({ err }, "Redis unavailable — session cache degraded to DB reads");
    // Non-fatal: the app works without Redis, just slower.
  }

  server.listen(env.PORT, config.http.host, () => {
    logger.info(
      { url: `http://${config.http.host}:${env.PORT}${config.api.root}${config.api.version}` },
      "Belioras API started",
    );
    logger.info("Socket.IO attached");
    if (isMailConfigured()) logger.info({ api: new URL(env.ZEPTOMAIL_API_URL).host, from: env.MAIL_FROM }, "Email: ZeptoMail connected");
    else logger.warn("Email: not connected (set ZEPTOMAIL_TOKEN). Emails wait in the outbox.");
  });

  // Once a minute; `unref` so it never keeps the process alive:
  //   - unpaid orders past their payment window are marked cancelled and the
  //     shopper told (their stock is already back on sale — holds lapse by time);
  //   - scheduled newsletter campaigns that are due are sent;
  //   - once a day, Customer Care is reminded of requests pending over 24 hours;
  //   - the email outbox is sent (queued emails, and failed ones due a retry).
  const sweep = () =>
    Promise.all([
      expireUnpaidOrders().then((ids) => ids.length && logger.info({ ids }, "Expired unpaid orders")),
      sendDueCampaigns().then((ids) => ids.length && logger.info({ ids }, "Sent scheduled campaigns")),
      remindPending().then((n) => n && logger.info({ pending: n }, "Reminded Customer Care of waiting requests")),
    ])
      .then(() => deliverQueued())
      .then((n) => n && logger.info({ sent: n }, "Sent emails"))
      .catch((err) => logger.error({ err }, "Background sweep failed"));
  sweep();
  setInterval(sweep, 60_000).unref();
}

function shutdown(signal) {
  logger.info({ signal }, "Shutdown signal received");
  server.close(async () => {
    await prisma.$disconnect();
    await redis.quit();
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

main();