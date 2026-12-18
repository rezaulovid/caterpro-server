import type { BookingStatus, PaymentStatus } from "../types/models.js";

export const BOOKING_STATUSES: readonly BookingStatus[] = [
  "Pending",
  "Confirmed",
  "Preparation",
  "In Progress",
  "Completed",
  "Rejected",
  "Cancelled",
] as const;

export const PAYMENT_STATUSES: readonly PaymentStatus[] = [
  "Unpaid",
  "Pending",
  "Paid",
  "Failed",
  "Refunded",
] as const;

/**
 * Valid manager-driven event progression. Payment is deliberately absent: it
 * is controlled only by verified gateway callbacks.
 */
export const EVENT_PROGRESS: Partial<Record<BookingStatus, BookingStatus>> = {
  Confirmed: "Preparation",
  Preparation: "In Progress",
  "In Progress": "Completed",
};

export function nextEventStatus(status: BookingStatus): BookingStatus | null {
  return EVENT_PROGRESS[status] ?? null;
}

/** Authoritative booking total: fixed package price per person × guests. */
export function calculateTotal(
  pricePerPerson: number,
  guestCount: number
): number {
  return Math.round(pricePerPerson * guestCount * 100) / 100;
}

export function isPayable(status: BookingStatus, paymentStatus: PaymentStatus): boolean {
  return status === "Completed" && paymentStatus !== "Paid";
}
