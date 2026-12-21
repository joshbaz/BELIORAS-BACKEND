/* Email Templates */

import { prisma } from "../../db/prisma.js";
import { env } from "../../config/index.js";
import { getStoreSettings } from "../settings/settings.service.js";
import { present as presentProduct } from "../products/products.service.js";

/**
 * Turns an outbox row into the email itself: subject, HTML and plain text.
 * Rows hold only what the flow knew (an order id, a token); the order,
 * campaign and store details are read here, when the email goes out. The
 * look follows the newsletter preview in the dashboard: the BELIORAS
 * wordmark, a gold rule, espresso on white.
 */

const C = { espresso: "#120700", soft: "#5c4a40", gold: "#9a7e48", goldLine: "#d9b166", rule: "#ccbab1", page: "#f6f6f6" };
const EUR = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });
const money = (n) => EUR.format(Number(n) || 0);

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** A site path → a full link; an absolute URL stays as it is. */
const url = (path) => (/^https?:\/\//i.test(path ?? "") ? path : `${env.CLIENT_ORIGIN.replace(/\/$/, "")}/${String(path ?? "").replace(/^\//, "")}`);

const font = "font-family:Georgia,'Times New Roman',serif";
const sans = "font-family:Helvetica,Arial,sans-serif";

/* --------------------------------------------------------------- Blocks -- */

const p = (text) => `<p style="margin:0 0 14px;${sans};font-size:14px;line-height:1.65;color:${C.soft}">${esc(text)}</p>`;
const paragraphs = (text) =>
  String(text ?? "")
    .split(/\n\s*\n/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map(p)
    .join("");

const button = (label, href) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:26px auto 8px"><tr><td style="background:${C.espresso}">` +
  `<a href="${esc(href)}" style="display:inline-block;padding:14px 28px;${sans};font-size:11px;font-weight:bold;letter-spacing:0.2em;text-transform:uppercase;color:#fefefe;text-decoration:none">${esc(label)}</a>` +
  `</td></tr></table>`;

const codeBox = (label, code) =>
  `<div style="margin:24px 0;border:1px dashed ${C.goldLine};padding:16px;text-align:center">` +
  `<p style="margin:0;${sans};font-size:10px;letter-spacing:0.25em;text-transform:uppercase;color:${C.soft}">${esc(label)}</p>` +
  `<p style="margin:8px 0 0;${font};font-size:24px;letter-spacing:0.2em;color:${C.espresso}">${esc(code)}</p></div>`;

/** Label/value rows: totals, tracking. */
const facts = (rows) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0;border-top:1px solid ${C.rule}">` +
  rows
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(
      ([k, v, strong]) =>
        `<tr><td style="padding:8px 0;${sans};font-size:13px;color:${C.soft}">${esc(k)}</td>` +
        `<td align="right" style="padding:8px 0;${sans};font-size:13px;color:${C.espresso};${strong ? "font-weight:bold" : ""}">${esc(v)}</td></tr>`,
    )
    .join("") +
  `</table>`;

function itemsTable(items = []) {
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 0;border-top:1px solid ${C.rule}">` +
    items
      .map((i) => {
        const detail = [i.color, i.size ? String(i.size).toUpperCase() : null, `Qty ${i.quantity ?? 1}`].filter(Boolean).join(" · ");
        return (
          `<tr><td style="padding:12px 0;border-bottom:1px solid ${C.rule};${sans};font-size:13px;color:${C.espresso}">${esc(i.name)}` +
          `<br><span style="font-size:12px;color:${C.soft}">${esc(detail)}</span></td>` +
          `<td align="right" valign="top" style="padding:12px 0;border-bottom:1px solid ${C.rule};${sans};font-size:13px;color:${C.espresso}">${money((i.price ?? 0) * (i.quantity ?? 1))}</td></tr>`
        );
      })
      .join("") +
    `</table>`
  );
}

function productGrid(products) {
  if (!products.length) return "";
  const cells = products.map(
    (pr) =>
      `<td width="50%" valign="top" style="padding:6px">` +
      `<a href="${esc(url(`/product/${pr.slug}`))}" style="text-decoration:none">` +
      (pr.image ? `<img src="${esc(url(pr.image))}" alt="${esc(pr.name)}" width="100%" style="display:block;width:100%;height:auto;border:0">` : "") +
      `<p style="margin:8px 0 0;${sans};font-size:12px;color:${C.espresso}">${esc(pr.name)}</p>` +
      `<p style="margin:2px 0 0;${sans};font-size:11px;color:${C.soft}">${money(pr.price)}</p></a></td>`,
  );
  const rows = [];
  for (let i = 0; i < cells.length; i += 2) rows.push(`<tr>${cells[i]}${cells[i + 1] ?? '<td width="50%"></td>'}</tr>`);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0">${rows.join("")}</table>`;
}

/** The frame every email shares. `footer` is extra small print (the newsletter's unsubscribe line). */
function layout({ preheader = "", heading, body, footer = "", store }) {
  const address = store.contact?.boutique ?? "";
  const support = store.contact?.support ?? "support@belioras.com";
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(heading)}</title></head>
<body style="margin:0;padding:0;background:${C.page}">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.page}"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff">
<tr><td align="center" style="padding:36px 40px 0">
<a href="${esc(url("/"))}" style="${font};font-size:20px;letter-spacing:0.3em;color:${C.gold};text-decoration:none">BELIORAS</a>
<div style="width:40px;height:1px;background:${C.goldLine};margin:14px auto 0"></div>
</td></tr>
<tr><td style="padding:28px 40px 36px">
<h1 style="margin:0 0 18px;text-align:center;${font};font-weight:normal;font-size:26px;line-height:1.25;color:${C.espresso}">${esc(heading)}</h1>
${body}
</td></tr>
<tr><td style="padding:18px 40px 30px;border-top:1px solid ${C.rule};${sans};font-size:11px;line-height:1.6;color:${C.soft};text-align:center">
${footer}Questions? Write to <a href="mailto:${esc(support)}" style="color:${C.gold}">${esc(support)}</a>.<br>Belioras${address ? ` · ${esc(address)}` : ""}
</td></tr>
</table></td></tr></table></body></html>`;
}

/** Plain text from the same pieces, for clients that do not show HTML. */
const plain = (...parts) => parts.flat().filter(Boolean).join("\n\n") + "\n\n— Belioras";

/* ------------------------------------------------------------ Templates -- */

const orderLink = (order) => url(order?.userId ? `/account/orders/${order.id}` : "/order-tracking");

async function loadOrder(id) {
  return id ? prisma.order.findUnique({ where: { id } }) : null;
}

/* ------------------------------------------------------- Customer Care -- */

/** A request, read when its email goes out; a deleted one has nothing to send. */
async function loadRequest(id) {
  const r = id ? await prisma.supportRequest.findUnique({ where: { id } }) : null;
  if (!r) throw Object.assign(new Error("The customer request no longer exists."), { permanent: true });
  return r;
}

const careFrom = (store) => `Belioras Customer Care <${store.contact?.support || "support@belioras.com"}>`;
const requestLink = (id) => url(`/dashboard/support?request=${encodeURIComponent(id)}`);
const quote = (html) => `<div style="margin:16px 0;padding:14px 16px;border-left:2px solid ${C.goldLine};background:${C.page}">${html}</div>`;
const sourceName = (r) => (r.source === "bella" ? "the chat with Bella" : "the contact page");

/** Who, how to reach them, which order — as fact rows. */
const requestFacts = (r) =>
  facts([
    ["Name", r.name],
    ["Email", r.email],
    ["Order", r.orderId ?? r.orderNumber],
    ["Subject", r.subject],
    ["Sent from", r.page ? `${sourceName(r)}, ${r.page}` : sourceName(r)],
  ]);

function transcriptBlock(lines = []) {
  if (!lines.length) return { html: "", text: null };
  const html =
    `<p style="margin:20px 0 6px;${sans};font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:${C.soft}">The conversation with Bella</p>` +
    quote(lines.map((l) => `<p style="margin:0 0 8px;${sans};font-size:13px;line-height:1.55;color:${C.espresso}"><strong>${esc(l.name)}:</strong> ${esc(l.text)}</p>`).join(""));
  return { html, text: ["The conversation with Bella:", ...lines.map((l) => `${l.name}: ${l.text}`)].join("\n") };
}

function threadBlock(r) {
  const items = [
    ...(r.replies ?? []).map((x) => ({ ...x, kind: "Reply" })),
    ...(r.notes ?? []).map((x) => ({ ...x, kind: x.escalation ? "Escalation note" : "Note" })),
  ].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  if (!items.length) return { html: "", text: null };
  const html =
    `<p style="margin:20px 0 6px;${sans};font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:${C.soft}">Replies and notes so far</p>` +
    items.map((x) => quote(`<p style="margin:0 0 6px;${sans};font-size:11px;color:${C.soft}">${esc(x.kind)} · ${esc(x.author?.name ?? "")}</p>${paragraphs(x.body)}`)).join("");
  return { html, text: items.map((x) => `${x.kind} (${x.author?.name ?? ""}): ${x.body}`).join("\n\n") };
}

const templates = {
  async "order-confirmation"(e) {
    const order = await loadOrder(e.orderId);
    const items = Array.isArray(order?.items) ? order.items : [];
    const heading = "Thank you for your order";
    const intro = `Your order ${e.orderId} is confirmed and we are preparing it in our atelier. We will write again as soon as it is on its way.`;
    const rows = [
      ["Subtotal", order && money(order.subtotal)],
      ["Discount", order?.discount ? `− ${money(order.discount)}` : null],
      ["Shipping", order && (order.shipping ? money(order.shipping) : "Free")],
      ["Total", money(order?.total ?? e.data.total), true],
      ["Invoice", e.data.invoiceNumber],
    ];
    return {
      heading,
      preheader: `Order ${e.orderId} confirmed.`,
      body: p(intro) + itemsTable(items) + facts(rows) + (order?.shippingAddress ? p(`Delivering to: ${order.shippingAddress}`) : "") + button("View your order", orderLink(order)),
      text: plain(heading, intro, items.map((i) => `${i.quantity ?? 1} × ${i.name} — ${money((i.price ?? 0) * (i.quantity ?? 1))}`).join("\n"), `Total: ${money(order?.total ?? e.data.total)}`, e.data.invoiceNumber && `Invoice: ${e.data.invoiceNumber}`, `View your order: ${orderLink(order)}`),
    };
  },

  async "order-shipped"(e) {
    const order = await loadOrder(e.orderId);
    const heading = "Your order is on its way";
    const intro = `Good news: order ${e.orderId} has left our atelier.`;
    return {
      heading,
      preheader: `Order ${e.orderId} has shipped.`,
      body: p(intro) + facts([["Carrier", e.data.carrier], ["Tracking", e.data.trackingRef]]) + button("Track your order", orderLink(order)),
      text: plain(heading, intro, e.data.carrier && `Carrier: ${e.data.carrier}`, e.data.trackingRef && `Tracking: ${e.data.trackingRef}`, `Track it: ${orderLink(order)}`),
    };
  },

  async "order-delivered"(e) {
    const order = await loadOrder(e.orderId);
    const heading = "Your order has arrived";
    const intro = `Order ${e.orderId} has been delivered. We hope you love it — and if you have a moment, we would be grateful for a review.`;
    return { heading, preheader: intro, body: p(intro) + button("View your order", orderLink(order)), text: plain(heading, intro, orderLink(order)) };
  },

  async "order-cancelled"(e) {
    const heading = "Your order is cancelled";
    const reason =
      e.data.reason === "expired"
        ? `Order ${e.orderId} was cancelled because payment was not completed in time. Nothing has been charged; the pieces are back in the shop if you would like to order again.`
        : `Order ${e.orderId} has been cancelled.`;
    const refund = e.data.refunded ? `A refund of ${money(e.data.refunded)} is on its way to your original payment method. It can take a few working days to appear.` : null;
    return { heading, preheader: reason, body: p(reason) + (refund ? p(refund) : "") + button("Visit the shop", url("/shop")), text: plain(heading, reason, refund) };
  },

  async "payment-failed"(e) {
    const heading = "Your payment didn't go through";
    const intro = `The payment for order ${e.orderId} was declined by your bank or payment provider, so nothing has been charged and the order is not confirmed.`;
    const next = "You're welcome to place the order again with another payment method. If you think this is a mistake, your bank can tell you more.";
    return { heading, preheader: intro, body: p(intro) + p(next) + button("Return to the shop", url("/shop")), text: plain(heading, intro, next, url("/shop")) };
  },

  async refund(e) {
    const heading = "Your refund is on its way";
    const intro = `We have refunded ${money(e.data.amount)} for order ${e.orderId} to your original payment method. It can take a few working days to appear.`;
    return { heading, preheader: intro, body: p(intro) + facts([["Credit note", e.data.creditNote]]), text: plain(heading, intro, e.data.creditNote && `Credit note: ${e.data.creditNote}`) };
  },

  async welcome(e) {
    const heading = `Welcome to Belioras${e.data.name ? `, ${String(e.data.name).split(" ")[0]}` : ""}`;
    const intro = "Your account is ready. Track your orders, keep your details for a quicker checkout, and save the pieces you love.";
    return { heading, preheader: intro, body: p(intro) + button("Discover the collection", url("/shop")), text: plain(heading, intro, url("/shop")) };
  },

  async "password-reset"(e, _store, secret) {
    const link = secret?.link ?? e.data.link;
    // In production the link is never stored (staff can read the outbox), so a
    // retry has nothing to send: the shopper asks for a new link instead.
    if (!link) throw Object.assign(new Error("The reset link is not kept, so this email cannot be retried. Ask for a new link."), { permanent: true });
    const heading = "Reset your password";
    const intro = `Someone asked to reset the password for this Belioras account. The link works once, for ${e.data.expiresInMinutes ?? 60} minutes.`;
    const after = "If it wasn't you, ignore this email: your password stays as it is.";
    return { heading, preheader: intro, body: p(intro) + button("Choose a new password", link) + p(after), text: plain(heading, intro, link, after) };
  },

  async "newsletter-confirm"(e) {
    const link = url(`/newsletter/confirm?token=${encodeURIComponent(e.data.token)}`);
    const heading = "Confirm your subscription";
    const intro = "One last step to join the Belioras Letter: confirm it's you. If you didn't sign up, ignore this email and you won't hear from us.";
    return { heading, preheader: intro, body: p(intro) + button("Confirm my subscription", link), text: plain(heading, intro, link) };
  },

  async "newsletter-welcome"(e) {
    const heading = "Welcome to the Belioras Letter";
    const intro = "You're on the list for new collections, private previews and stories from the atelier.";
    return {
      heading,
      preheader: intro,
      body: p(intro) + (e.data.couponCode ? codeBox("Your welcome code", e.data.couponCode) : "") + button("Discover the collection", url("/shop")),
      text: plain(heading, intro, e.data.couponCode && `Your welcome code: ${e.data.couponCode}`, url("/shop")),
    };
  },

  async campaign(e) {
    const campaign = await prisma.campaign.findUnique({ where: { id: e.data.campaignId } });
    if (!campaign) throw Object.assign(new Error("The campaign was deleted."), { permanent: true });
    const rows = campaign.productIds?.length ? await prisma.product.findMany({ where: { id: { in: campaign.productIds }, deletedAt: null } }) : [];
    const products = rows.map((r) => presentProduct(r, { audience: "public" })).map((pr) => ({ ...pr, image: pr.images?.[0] }));
    const unsubscribe = url(`/newsletter/unsubscribe?token=${encodeURIComponent(e.data.unsubscribeToken ?? "")}`);
    const cta = campaign.cta?.label ? button(campaign.cta.label, url(campaign.cta.url || "/shop")) : "";
    return {
      heading: campaign.heading || campaign.subject,
      preheader: campaign.previewText,
      body: paragraphs(campaign.body) + productGrid(products) + cta,
      footer: `You are receiving this because you joined the Belioras Letter. <a href="${esc(unsubscribe)}" style="color:${C.gold}">Unsubscribe</a> in one click.<br>`,
      text: plain(campaign.heading || campaign.subject, campaign.body, campaign.cta?.label && `${campaign.cta.label}: ${url(campaign.cta.url || "/shop")}`, `Unsubscribe: ${unsubscribe}`),
    };
  },

  async "support-new"(e) {
    const r = await loadRequest(e.data.requestId);
    const heading = "A customer is asking for a person";
    const intro = `${r.name} wrote through ${sourceName(r)}.`;
    const convo = transcriptBlock(r.transcript);
    return {
      heading,
      preheader: r.message.slice(0, 120),
      body: p(intro) + requestFacts(r) + quote(paragraphs(r.message)) + convo.html + button("Open in the dashboard", requestLink(r.id)) + p("Replying to this email answers the customer directly, but replies sent from the dashboard are kept with the request."),
      text: plain(heading, intro, `Email: ${r.email}`, r.orderNumber && `Order: ${r.orderId ?? r.orderNumber}`, r.message, convo.text, `Open it: ${requestLink(r.id)}`),
      replyTo: r.email,
    };
  },

  async "support-ack"(e, store) {
    const r = await loadRequest(e.data.requestId);
    const heading = `Thank you, ${String(r.name).split(" ")[0]}`;
    const intro = "Our Customer Care team has your request and will reply within one working day.";
    return {
      heading,
      preheader: intro,
      body: p(intro) + p("For reference, this is what you sent:") + quote(paragraphs(r.message)) + p("If there's anything to add, simply reply to this email."),
      text: plain(heading, intro, "What you sent:", r.message),
      from: careFrom(store),
      replyTo: store.contact?.support,
    };
  },

  async "support-reply"(e, store) {
    const r = await loadRequest(e.data.requestId);
    const reply = (r.replies ?? []).find((x) => x.id === e.data.replyId);
    if (!reply) throw Object.assign(new Error("The reply is no longer on the request."), { permanent: true });
    const heading = `Hello ${String(r.name).split(" ")[0]}`;
    return {
      heading,
      preheader: reply.body.slice(0, 120),
      body:
        paragraphs(reply.body) +
        p(`${reply.author?.name ?? "Belioras"} · Belioras Customer Care`) +
        `<p style="margin:24px 0 6px;${sans};font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:${C.soft}">Your message</p>` +
        quote(paragraphs(r.message)),
      text: plain(reply.body, `${reply.author?.name ?? "Belioras"}, Belioras Customer Care`, "Your message:", r.message),
      from: careFrom(store),
      replyTo: store.contact?.support,
    };
  },

  async "support-escalation"(e, store) {
    const r = await loadRequest(e.data.requestId);
    const note = (r.notes ?? []).find((x) => x.id === e.data.noteId);
    const heading = "A customer request needs management";
    const why = note ? `${note.author?.name ?? "Customer Care"} escalated it: ${note.body}` : "Customer Care escalated it.";
    const convo = transcriptBlock(r.transcript);
    const thread = threadBlock(r);
    return {
      heading,
      preheader: why.slice(0, 120),
      body: quote(paragraphs(why)) + requestFacts(r) + p("The customer's message:") + quote(paragraphs(r.message)) + convo.html + thread.html + button("Open in the dashboard", requestLink(r.id)),
      text: plain(heading, why, `From: ${r.name} <${r.email}>`, r.message, convo.text, thread.text, `Open it: ${requestLink(r.id)}`),
      replyTo: store.contact?.support,
    };
  },

  async "support-reminder"(e) {
    const ids = Array.isArray(e.data.requestIds) ? e.data.requestIds : [];
    const rows = ids.length ? await prisma.supportRequest.findMany({ where: { id: { in: ids }, status: "pending" }, orderBy: { createdAt: "asc" } }) : [];
    if (!rows.length) throw Object.assign(new Error("Every request in this reminder has been picked up."), { permanent: true });
    const heading = "Customer requests still waiting";
    const intro = `${rows.length} ${rows.length === 1 ? "request has" : "requests have"} been pending for more than a day.`;
    const list =
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0;border-top:1px solid ${C.rule}">` +
      rows
        .map(
          (r) =>
            `<tr><td style="padding:10px 0;border-bottom:1px solid ${C.rule};${sans};font-size:13px;color:${C.espresso}">${esc(r.name)}` +
            `<br><span style="font-size:12px;color:${C.soft}">${esc(r.message.slice(0, 90))}</span></td>` +
            `<td align="right" style="padding:10px 0;border-bottom:1px solid ${C.rule};${sans};font-size:12px"><a href="${esc(requestLink(r.id))}" style="color:${C.gold}">Open</a></td></tr>`,
        )
        .join("") +
      `</table>`;
    return {
      heading,
      preheader: intro,
      body: p(intro) + list + button("Open Customer Care", url("/dashboard/support")),
      text: plain(heading, intro, rows.map((r) => `${r.name}: ${requestLink(r.id)}`).join("\n")),
    };
  },

  async "contact-received"(e) {
    const heading = "New message from the contact form";
    const from = `From: ${e.data.replyTo}`;
    return {
      heading,
      preheader: from,
      body: p(from) + `<div style="margin:16px 0;padding:16px;border-left:2px solid ${C.goldLine};background:${C.page}">${paragraphs(e.data.message)}</div>` + p("Reply to this email to answer the shopper directly."),
      text: plain(heading, from, e.data.message),
      replyTo: e.data.replyTo,
    };
  },
};

export const TEMPLATE_TYPES = Object.keys(templates);

/**
 * The email to send for an outbox row.
 * @param {{ type: string, subject: string, orderId?: string, data: object }} email
 * @param {object} [secret] what the flow passed but did not store (the reset link)
 * @returns {Promise<{ subject: string, html: string, text: string, replyTo?: string }>}
 */
export async function renderEmail(email, secret) {
  const template = templates[email.type];
  if (!template) throw Object.assign(new Error(`No template for "${email.type}" emails.`), { permanent: true });
  const store = await getStoreSettings();
  const e = { ...email, data: email.data ?? {} };
  const out = await template(e, store, secret);
  return {
    subject: email.subject,
    html: layout({ ...out, store }),
    text: out.text,
    replyTo: out.replyTo ?? env.MAIL_REPLY_TO ?? store.contact?.support,
    ...(out.from ? { from: out.from } : {}),
  };
}
