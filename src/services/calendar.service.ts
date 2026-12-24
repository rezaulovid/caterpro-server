import type { Filter } from "mongodb";

import { bookings } from "../db/collections.js";
import { ApiError } from "../lib/http.js";
import type { AuthUser, BookingDocument, BookingStatus } from "../types/models.js";

export interface CalendarEvent {
  bookingId: string;
  bookingNumber: string;
  title: string;
  eventType: string;
  eventDate: Date;
  customerName: string;
  packageName: string;
  location: string;
  guestCount: number;
  status: BookingStatus;
  paymentStatus: BookingDocument["paymentStatus"];
  /** Display grouping for the calendar legend and item styling. */
  phase: "upcoming" | "ongoing" | "completed";
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseDay(value: string, field: string): Date {
  if (!ISO_DATE.test(value)) {
    throw ApiError.badRequest(`${field} must be a valid YYYY-MM-DD date.`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw ApiError.badRequest(`${field} must be a valid calendar date.`);
  }
  return date;
}

function toPhase(status: BookingStatus): CalendarEvent["phase"] {
  if (status === "Completed") return "completed";
  if (status === "In Progress") return "ongoing";
  return "upcoming";
}

/**
 * Manager-scoped calendar events read from real bookings, sorted by event date.
 * Rejected and Cancelled bookings are excluded.
 */
export async function getManagerCalendar(
  manager: AuthUser,
  query: { from?: string; to?: string }
): Promise<{
  data: CalendarEvent[];
  range: { from: string; to: string };
}> {
  const now = new Date();
  const defaultFrom = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
  );
  const defaultTo = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 0)
  );

  const fromDate = query.from
    ? parseDay(query.from, "from")
    : defaultFrom;
  const toDate = query.to ? parseDay(query.to, "to") : defaultTo;

  if (toDate < fromDate) {
    throw ApiError.badRequest("The 'to' date must not precede 'from'.");
  }
  if (toDate.getTime() - fromDate.getTime() > 400 * 86_400_000) {
    throw ApiError.badRequest("Calendar range cannot exceed 400 days.");
  }

  const endExclusive = new Date(toDate.getTime() + 86_400_000);
  const filter: Filter<BookingDocument> = {
    managerId: manager.id,
    status: { $nin: ["Rejected", "Cancelled"] },
    eventDate: { $gte: fromDate, $lt: endExclusive },
  };

  const docs = await bookings()
    .find(filter)
    .sort({ eventDate: 1, createdAt: 1 })
    .toArray();

  const data: CalendarEvent[] = docs.map((doc) => ({
    bookingId: doc._id.toHexString(),
    bookingNumber: doc.bookingNumber,
    title: `${doc.packageSnapshot.name} — ${doc.eventType}`,
    eventType: doc.eventType,
    eventDate: doc.eventDate,
    customerName: doc.customerName,
    packageName: doc.packageSnapshot.name,
    location: doc.location,
    guestCount: doc.guestCount,
    status: doc.status,
    paymentStatus: doc.paymentStatus,
    phase: toPhase(doc.status),
  }));

  return {
    data,
    range: {
      from: fromDate.toISOString().slice(0, 10),
      to: toDate.toISOString().slice(0, 10),
    },
  };
}
