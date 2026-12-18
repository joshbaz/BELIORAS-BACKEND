/**
 * Sends one test email the way the server sends every email (ZeptoMail), in
 * the Belioras layout, and prints what happened: ZeptoMail's id, or its exact
 * reason for refusing.
 *
 *   yarn mail:test you@example.com
 */
import "dotenv/config";
import { env } from "../src/config/index.js";
import { isMailConfigured, sendMail } from "../src/features/emails/mailer.js";
import { renderEmail } from "../src/features/emails/templates.js";
import { prisma } from "../src/db/prisma.js";

const to = process.argv[2];
if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
  console.log("Say who to send it to: yarn mail:test you@example.com");
  process.exit(1);
}
if (!isMailConfigured()) {
  console.log("Email is not set up: put ZEPTOMAIL_TOKEN in server/.env first.");
  process.exit(1);
}

console.log(`Sending through ZeptoMail (${new URL(env.ZEPTOMAIL_API_URL).host}), from ${env.MAIL_FROM}…`);
try {
  const email = await renderEmail({ type: "welcome", subject: "Belioras test email", data: { name: "" } });
  const id = await sendMail({ to, ...email });
  console.log(`Sent${id ? ` (id ${id})` : ""}. Check the inbox, and the spam folder.`);
  process.exitCode = 0;
} catch (error) {
  console.log(`Not sent: ${error.message}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
