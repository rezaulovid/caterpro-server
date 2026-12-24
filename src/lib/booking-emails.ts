import { detailRows, emailTemplate, sendTransactionalEmail } from "./email.js";
import type { BookingDocument, TransactionDocument } from "../types/models.js";

function formatAmount(amount: number, currency = "BDT"): string {
  return `${new Intl.NumberFormat("en-BD", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)} ${currency}`;
}

/** Sent to the customer when a booking request is first submitted. */
export async function sendBookingSubmittedEmail(
  booking: BookingDocument
): Promise<void> {
  const bodyHtml = `<p>We have received your booking request and sent it to <strong>${escapeHtmlText(booking.managerName)}</strong> for approval.</p>
    ${detailRows([
      ["Booking ID", booking.bookingNumber],
      ["Package", booking.packageSnapshot.name],
      ["Event Type", booking.eventType],
      ["Event Date", booking.eventDate.toISOString().slice(0, 10)],
      ["Location", booking.location],
      ["Guests", String(booking.guestCount)],
      ["Fixed Price Per Person", formatAmount(booking.packageSnapshot.pricePerPerson)],
      ["Total Amount", formatAmount(booking.totalAmount)],
      ["Booking Status", booking.status],
      ["Payment Status", booking.paymentStatus],
    ])}
    <p>No payment is due yet. You will be notified when the catering manager accepts or rejects your request.</p>`;

  const { text, html } = emailTemplate({
    title: "Booking Request Submitted",
    greeting: `Hello ${booking.customerName},`,
    bodyHtml,
    footerNote:
      "Fixed package pricing only — CaterPro does not issue custom quotations or negotiate prices.",
  });

  await sendTransactionalEmail({
    dedupeKey: `booking-submitted:${booking._id.toHexString()}`,
    type: "booking_submitted",
    userId: booking.customerId,
    email: booking.customerEmail,
    name: booking.customerName,
    subject: `CaterPro: Booking request ${booking.bookingNumber} submitted`,
    text,
    html,
    bookingId: booking._id,
  });
}

/** Sent to the customer when a manager accepts the booking. */
export async function sendBookingAcceptedEmail(
  booking: BookingDocument
): Promise<void> {
  const bodyHtml = `<p>Good news! <strong>${escapeHtmlText(booking.managerName)}</strong> has approved your booking request.</p>
    ${detailRows([
      ["Booking ID", booking.bookingNumber],
      ["Package", booking.packageSnapshot.name],
      ["Event Date", booking.eventDate.toISOString().slice(0, 10)],
      ["Location", booking.location],
      ["Guests", String(booking.guestCount)],
      ["Total Amount", formatAmount(booking.totalAmount)],
      ["Booking Status", booking.status],
      ["Payment Status", booking.paymentStatus],
    ])}
    <p>Your booking confirmation PDF is available in your booking details page. Payment becomes available only after the event is marked completed.</p>`;

  const { text, html } = emailTemplate({
    title: "Booking Confirmed",
    greeting: `Hello ${booking.customerName},`,
    bodyHtml,
  });

  await sendTransactionalEmail({
    dedupeKey: `booking-accepted:${booking._id.toHexString()}`,
    type: "booking_accepted",
    userId: booking.customerId,
    email: booking.customerEmail,
    name: booking.customerName,
    subject: `CaterPro: Booking ${booking.bookingNumber} confirmed`,
    text,
    html,
    bookingId: booking._id,
  });
}

/** Sent to the customer when a manager rejects the booking. */
export async function sendBookingRejectedEmail(
  booking: BookingDocument,
  reason: string
): Promise<void> {
  const bodyHtml = `<p><strong>${escapeHtmlText(booking.managerName)}</strong> could not approve your booking request.</p>
    ${detailRows([
      ["Booking ID", booking.bookingNumber],
      ["Package", booking.packageSnapshot.name],
      ["Event Date", booking.eventDate.toISOString().slice(0, 10)],
      ["Booking Status", booking.status],
      ["Reason", reason],
    ])}
    <p>You can browse other available packages and submit a new booking request at any time.</p>`;

  const { text, html } = emailTemplate({
    title: "Booking Request Rejected",
    greeting: `Hello ${booking.customerName},`,
    bodyHtml,
  });

  await sendTransactionalEmail({
    dedupeKey: `booking-rejected:${booking._id.toHexString()}`,
    type: "booking_rejected",
    userId: booking.customerId,
    email: booking.customerEmail,
    name: booking.customerName,
    subject: `CaterPro: Booking request ${booking.bookingNumber} was not approved`,
    text,
    html,
    bookingId: booking._id,
  });
}

/** Sent to the customer when the manager marks the event Completed. */
export async function sendEventCompletedEmail(
  booking: BookingDocument
): Promise<void> {
  const bodyHtml = `<p><strong>${escapeHtmlText(booking.managerName)}</strong> has marked your event as completed. Your payment is now available in full.</p>
    ${detailRows([
      ["Booking ID", booking.bookingNumber],
      ["Package", booking.packageSnapshot.name],
      ["Event Date", booking.eventDate.toISOString().slice(0, 10)],
      ["Guests", String(booking.guestCount)],
      ["Total Amount Due", formatAmount(booking.totalAmount)],
      ["Booking Status", booking.status],
      ["Payment Status", booking.paymentStatus],
    ])}
    <p>Sign in to your customer dashboard to complete the full payment for this booking.</p>`;

  const { text, html } = emailTemplate({
    title: "Event Completed — Payment Available",
    greeting: `Hello ${booking.customerName},`,
    bodyHtml,
  });

  await sendTransactionalEmail({
    dedupeKey: `event-completed:${booking._id.toHexString()}`,
    type: "event_completed",
    userId: booking.customerId,
    email: booking.customerEmail,
    name: booking.customerName,
    subject: `CaterPro: Event for booking ${booking.bookingNumber} completed`,
    text,
    html,
    bookingId: booking._id,
  });
}

/** Sent to the customer after a verified full payment. */
export async function sendPaymentCompletedEmail(
  transaction: TransactionDocument
): Promise<void> {
  const bodyHtml = `<p>Your payment for booking <strong>${escapeHtmlText(transaction.bookingNumber)}</strong> has been verified successfully.</p>
    ${detailRows([
      ["Booking ID", transaction.bookingNumber],
      ["Transaction ID", transaction.transactionId],
      ["Amount Paid", formatAmount(transaction.amount, transaction.currency)],
      ["Payment Method", transaction.paymentMethod],
      ["Payment Status", "Paid"],
    ])}
    <p>Thank you for choosing CaterPro. Your booking is now fully paid.</p>`;

  const { text, html } = emailTemplate({
    title: "Payment Completed",
    greeting: `Hello ${transaction.customerName},`,
    bodyHtml,
  });

  await sendTransactionalEmail({
    dedupeKey: `payment-completed:${transaction.transactionId}`,
    type: "payment_completed",
    userId: transaction.customerId,
    subject: `CaterPro: Payment completed for booking ${transaction.bookingNumber}`,
    text,
    html,
    bookingId: transaction.bookingId,
  });
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
