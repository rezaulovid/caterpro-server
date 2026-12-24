import nodemailer from "nodemailer";
import { ObjectId } from "mongodb";

import { env } from "../config/env.js";
import { emailDeliveries, users } from "../db/collections.js";
import type { UserDocument } from "../types/models.js";

export type TransactionalEmailType =
  | "booking_submitted"
  | "booking_accepted"
  | "booking_rejected"
  | "payment_completed"
  | "event_completed";

export interface TransactionalEmailInput {
  /** Stable key identifying the business event; guarantees at-most-once delivery. */
  dedupeKey: string;
  type: TransactionalEmailType;
  userId: string;
  /** Optional fallback if the user record cannot be read. */
  email?: string;
  /** Optional fallback display name. */
  name?: string;
  subject: string;
  text: string;
  html: string;
  bookingId?: ObjectId | null;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Shared branded HTML wrapper for all CaterPro transactional emails. */
export function emailTemplate(input: {
  title: string;
  greeting: string;
  bodyHtml: string;
  footerNote?: string;
}): { text: string; html: string } {
  const text = [
    "CaterPro",
    "",
    input.title,
    "",
    input.greeting,
    "",
    input.bodyHtml.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
    input.footerNote ? `\n${input.footerNote}` : "",
    "\n— CaterPro",
  ]
    .filter(Boolean)
    .join("\n");

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body style="margin:0;background:#f6f0e5;font-family:Arial,Helvetica,sans-serif;color:#24352f;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f0e5;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e8e3d9;">
        <tr>
          <td style="background:#173f35;border-bottom:4px solid #d97745;padding:24px 32px;">
            <div style="font-family:Georgia,serif;font-size:26px;font-weight:bold;color:#f6f0e5;">CaterPro</div>
            <div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#c3d7cd;margin-top:4px;">${escapeHtml(input.title)}</div>
          </td>
        </tr>
        <tr>
          <td style="padding:28px 32px;">
            <p style="margin:0 0 16px;font-size:15px;">${escapeHtml(input.greeting)}</p>
            <div style="font-size:14px;line-height:1.65;">${input.bodyHtml}</div>
            ${input.footerNote ? `<p style="margin:20px 0 0;font-size:12px;color:#777f79;">${escapeHtml(input.footerNote)}</p>` : ""}
          </td>
        </tr>
        <tr>
          <td style="background:#f6f0e5;padding:16px 32px;font-size:11px;color:#777f79;text-align:center;">
            CaterPro • Exceptional Catering. Unforgettable Moments.
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  return { text, html };
}

export function detailRows(rows: Array<[string, string]>): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0;border:1px solid #e8e3d9;border-radius:8px;">
    ${rows
      .map(
        ([label, value]) => `<tr>
          <td style="padding:9px 14px;border-bottom:1px solid #e8e3d9;font-size:12px;color:#777f79;width:42%;">${escapeHtml(label)}</td>
          <td style="padding:9px 14px;border-bottom:1px solid #e8e3d9;font-size:13px;font-weight:bold;color:#24352f;">${escapeHtml(value)}</td>
        </tr>`
      )
      .join("")}
  </table>`;
}

let transporter: ReturnType<typeof nodemailer.createTransport> | null = null;

function getTransporter() {
  if (!env.email.configured || !env.email.host) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.email.host,
      port: env.email.port,
      secure: env.email.secure,
      ...(env.email.user
        ? {
            auth: {
              user: env.email.user,
              pass: env.email.password ?? "",
            },
          }
        : {}),
    });
  }
  return transporter;
}

/**
 * Sends a transactional email with a MongoDB-backed dedupe ledger.
 *
 * SMTP credentials live only in the backend environment. Missing configuration
 * or transport failures are logged and swallowed so the triggering booking or
 * payment operation never fails because of email delivery.
 */
export async function sendTransactionalEmail(
  input: TransactionalEmailInput
): Promise<void> {
  try {
    const existing = await emailDeliveries().findOne({
      dedupeKey: input.dedupeKey,
    });
    if (existing && existing.status === "sent") return;

    const user = await users().findOne({ id: input.userId });
    const recipient = user?.email ?? input.email;
    const recipientName = user?.name ?? input.name ?? "Customer";

    if (!recipient) {
      console.warn(`[email] No recipient for user ${input.userId}; skipping ${input.type}.`);
      return;
    }

    const now = new Date();

    // Claim the dedupe key atomically so concurrent callbacks cannot double-send.
    const claim = await emailDeliveries().updateOne(
      { dedupeKey: input.dedupeKey, status: { $ne: "sent" } },
      {
        $setOnInsert: {
          _id: new ObjectId(),
          dedupeKey: input.dedupeKey,
          userId: input.userId,
          email: recipient,
          type: input.type,
          subject: input.subject,
          bookingId: input.bookingId ?? null,
          status: "pending" as const,
          createdAt: now,
        },
      },
      { upsert: true }
    );

    if (claim.upsertedCount === 0 && claim.modifiedCount === 0) {
      return;
    }

    const transport = getTransporter();
    if (!transport) {
      // Keep the ledger entry so enabling SMTP later will not replay old events.
      await emailDeliveries().updateOne(
        { dedupeKey: input.dedupeKey },
        { $set: { status: "failed", error: "SMTP not configured", sentAt: null } }
      );
      console.info(`[email] SMTP not configured; skipped ${input.type} for ${recipient}.`);
      return;
    }

    try {
      await transport.sendMail({
        from: {
          name: env.email.fromName,
          address: env.email.from ?? env.email.user ?? "no-reply@caterpro.local",
        },
        to: { name: recipientName, address: recipient },
        subject: input.subject,
        text: input.text,
        html: input.html,
      });

      await emailDeliveries().updateOne(
        { dedupeKey: input.dedupeKey },
        { $set: { status: "sent", error: null, sentAt: new Date() } }
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await emailDeliveries().updateOne(
        { dedupeKey: input.dedupeKey },
        { $set: { status: "failed", error: message, sentAt: null } }
      );
      console.error(`[email] Failed to send ${input.type} to ${recipient}:`, error);
    }
  } catch (error) {
    // Email is strictly best-effort.
    console.error("[email] Unexpected error while processing email:", error);
  }
}
