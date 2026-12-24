import { ObjectId, type Filter } from "mongodb";
import {
  bookings,
  managerProfiles,
  packages,
  transactions,
  users,
} from "../db/collections.js";
import {
  calculateTotal,
  isPayable,
  nextEventStatus,
} from "../lib/booking-rules.js";
import { ApiError } from "../lib/http.js";
import { recordAudit } from "../lib/audit.js";
import { generateBookingNumber, toObjectId } from "../lib/ids.js";
import { notifyUser } from "../lib/notifications.js";
import { buildPagination, getPagination } from "../lib/pagination.js";
import { escapeRegex } from "../lib/text.js";
import {
  sendBookingAcceptedEmail,
  sendBookingRejectedEmail,
  sendBookingSubmittedEmail,
  sendEventCompletedEmail,
} from "../lib/booking-emails.js";
import { renderBookingConfirmationPdf } from "../lib/pdf.js";
import { isManagerEligible } from "../lib/user-lookup.js";
import type {
  AuthUser,
  BookingDocument,
  BookingIssue,
  BookingIssueStatus,
  BookingIssueType,
  BookingStatus,
  BookingStatusEntry,
  MenuItem,
} from "../types/models.js";
import type {
  CreateBookingInput,
  ListBookingsQuery,
} from "../validators/booking.js";

export interface BookingPaymentSummary {
  transactionId: string;
  amount: number;
  currency: string;
  paymentMethod: string;
  status: string;
  createdAt: Date;
  paidAt?: Date | null;
}

export interface PublicBooking {
  id: string;
  bookingNumber: string;
  customer: { id: string; name: string; email: string };
  manager: { id: string; name: string };
  package: {
    id: string;
    name: string;
    description: string;
    image: string;
    category: string;
    categorySlug: string;
    pricePerPerson: number;
    minimumGuests: number;
    menuItems: MenuItem[];
  };
  eventType: string;
  eventDate: Date;
  location: string;
  guestCount: number;
  specialInstructions: string;
  totalAmount: number;
  status: BookingStatus;
  paymentStatus: BookingDocument["paymentStatus"];
  rejectionReason: string | null;
  statusHistory: BookingStatusEntry[];
  issues?: Array<{
    id: string;
    type: BookingIssueType;
    description: string;
    status: BookingIssueStatus;
    reportedBy: string;
    createdAt: Date;
    updatedAt: Date;
    resolvedAt: Date | null;
    resolutionNote: string | null;
  }>;
  allowedActions: {
    canCancel: boolean;
    canPay: boolean;
    canDecide: boolean;
    canUpdateStatus: boolean;
    nextEventStatus: BookingStatus | null;
  };
  payment?: BookingPaymentSummary | null;
  createdAt: Date;
  updatedAt: Date;
}

function serializeBooking(
  doc: BookingDocument & { _id: ObjectId },
  viewer: AuthUser,
  payment?: BookingPaymentSummary | null
): PublicBooking {
  const isCustomerOwner =
    viewer.role === "customer" && viewer.id === doc.customerId;
  const isManagerOwner =
    viewer.role === "manager" && viewer.id === doc.managerId;
  const isAdmin = viewer.role === "admin";

  const canCancel =
    doc.status === "Pending" && (isCustomerOwner || isAdmin);
  const canPay =
    isCustomerOwner && isPayable(doc.status, doc.paymentStatus);
  const canDecide =
    doc.status === "Pending" && (isManagerOwner || isAdmin);
  const canUpdateStatus =
    ["Confirmed", "Preparation", "In Progress"].includes(doc.status) &&
    (isManagerOwner || isAdmin);

  return {
    id: doc._id.toHexString(),
    bookingNumber: doc.bookingNumber,
    customer: {
      id: doc.customerId,
      name: doc.customerName,
      email: doc.customerEmail,
    },
    manager: { id: doc.managerId, name: doc.managerName },
    package: {
      id: doc.packageSnapshot.packageId,
      name: doc.packageSnapshot.name,
      description: doc.packageSnapshot.description,
      image: doc.packageSnapshot.image,
      category: doc.packageSnapshot.categoryName,
      categorySlug: doc.packageSnapshot.categorySlug,
      pricePerPerson: doc.packageSnapshot.pricePerPerson,
      minimumGuests: doc.packageSnapshot.minimumGuests,
      menuItems: doc.packageSnapshot.menuItems,
    },
    eventType: doc.eventType,
    eventDate: doc.eventDate,
    location: doc.location,
    guestCount: doc.guestCount,
    specialInstructions: doc.specialInstructions ?? "",
    totalAmount: doc.totalAmount,
    status: doc.status,
    paymentStatus: doc.paymentStatus,
    rejectionReason: doc.rejectionReason ?? null,
    statusHistory: doc.statusHistory ?? [],
    ...(isAdmin
      ? {
          issues: (doc.issues ?? []).map((issue) => ({
            id: issue.id.toHexString(),
            type: issue.type,
            description: issue.description,
            status: issue.status,
            reportedBy: issue.reportedBy,
            createdAt: issue.createdAt,
            updatedAt: issue.updatedAt,
            resolvedAt: issue.resolvedAt ?? null,
            resolutionNote: issue.resolutionNote ?? null,
          })),
        }
      : {}),
    allowedActions: {
      canCancel,
      canPay,
      canDecide,
      canUpdateStatus,
      nextEventStatus: nextEventStatus(doc.status),
    },
    ...(payment !== undefined ? { payment } : {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function assertCanAccessBooking(doc: BookingDocument, user: AuthUser): void {
  if (user.role === "admin") return;
  if (user.role === "customer" && doc.customerId === user.id) return;
  if (user.role === "manager" && doc.managerId === user.id) return;

  throw ApiError.forbidden("You do not have access to this booking.");
}

async function buildPaymentSummary(
  bookingId: ObjectId
): Promise<BookingPaymentSummary | null> {
  const latest = await transactions()
    .find({ bookingId })
    .sort({ createdAt: -1 })
    .limit(1)
    .next();

  if (!latest) return null;

  return {
    transactionId: latest.transactionId,
    amount: latest.amount,
    currency: latest.currency,
    paymentMethod: latest.paymentMethod,
    status: latest.status,
    createdAt: latest.createdAt,
    paidAt: latest.paidAt ?? null,
  };
}

export async function createBooking(
  customer: AuthUser,
  input: CreateBookingInput
): Promise<PublicBooking> {
  const packageId = toObjectId(input.packageId, "package id");
  const packageDoc = await packages().findOne({ _id: packageId });

  if (!packageDoc || !packageDoc.isVisible || packageDoc.status !== "published") {
    throw ApiError.notFound(
      "This catering package is not available for booking."
    );
  }

  const manager = await users().findOne({
    $or: [
      ...(ObjectId.isValid(packageDoc.managerId)
        ? [{ _id: new ObjectId(packageDoc.managerId) }]
        : []),
      { id: packageDoc.managerId },
    ],
  });

  if (
    !isManagerEligible(manager)
  ) {
    throw ApiError.badRequest(
      "This catering package is currently unavailable."
    );
  }

  if (input.guestCount < packageDoc.minimumGuests) {
    throw ApiError.badRequest(
      `This package requires a minimum of ${packageDoc.minimumGuests} guests.`
    );
  }

  const totalAmount = calculateTotal(
    packageDoc.pricePerPerson,
    input.guestCount
  );

  const profile = await managerProfiles().findOne({
    userId: packageDoc.managerId,
  });
  const managerName =
    profile?.businessName?.trim() || manager.name || "Catering Partner";

  const now = new Date();
  const status: BookingStatus = "Pending";
  const historyEntry: BookingStatusEntry = {
    status,
    changedAt: now,
    changedBy: customer.id,
    note: "Booking request submitted.",
  };

  const doc: BookingDocument = {
    _id: new ObjectId(),
    bookingNumber: generateBookingNumber(),
    customerId: customer.id,
    customerName: customer.name,
    customerEmail: customer.email,
    managerId: packageDoc.managerId,
    managerName,
    packageId: packageDoc._id,
    packageSnapshot: {
      packageId: packageDoc._id.toHexString(),
      name: packageDoc.name,
      description: packageDoc.description,
      image: packageDoc.image,
      categoryName: packageDoc.categoryName,
      categorySlug: packageDoc.categorySlug,
      pricePerPerson: packageDoc.pricePerPerson,
      minimumGuests: packageDoc.minimumGuests,
      menuItems: packageDoc.menuItems.map((item) => ({ ...item })),
    },
    eventType: input.eventType,
    eventDate: input.eventDate,
    location: input.location,
    guestCount: input.guestCount,
    specialInstructions: input.specialInstructions ?? "",
    totalAmount,
    status,
    paymentStatus: "Unpaid",
    rejectionReason: null,
    statusHistory: [historyEntry],
    createdAt: now,
    updatedAt: now,
  };

  await bookings().insertOne(doc);

  await notifyUser({
    userId: doc.managerId,
    type: "booking_requested",
    title: "New booking request",
    message: `${customer.name} requested ${doc.packageSnapshot.name} for ${doc.guestCount} guests.`,
    bookingId: doc._id,
  });

  await sendBookingSubmittedEmail(doc);

  return serializeBooking(doc, customer);
}

export async function listBookings(
  user: AuthUser,
  query: ListBookingsQuery
): Promise<{
  data: PublicBooking[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const { page, limit, skip } = getPagination(query.page, query.limit);
  const filter: Filter<BookingDocument> = {};

  if (user.role === "customer") filter.customerId = user.id;
  if (user.role === "manager") filter.managerId = user.id;

  if (query.status) filter.status = query.status;
  if (query.statuses) {
    const allowed: readonly BookingStatus[] = [
      "Pending",
      "Confirmed",
      "Preparation",
      "In Progress",
      "Completed",
      "Rejected",
      "Cancelled",
    ];
    const statuses = query.statuses
      .split(",")
      .map((value) => value.trim())
      .filter((value): value is BookingStatus =>
        (allowed as readonly string[]).includes(value)
      );
    if (statuses.length > 0) {
      filter.status = { $in: statuses };
    }
  }
  if (query.paymentStatus) filter.paymentStatus = query.paymentStatus;

  // Event workflow groups: Confirmed → Preparation → In Progress → Completed.
  if (query.stage === "upcoming") {
    filter.status = { $in: ["Confirmed", "Preparation"] };
  } else if (query.stage === "ongoing") {
    filter.status = "In Progress";
  } else if (query.stage === "completed") {
    filter.status = "Completed";
  }

  if (query.awaitingPayment === "true") {
    filter.status = "Completed";
    filter.paymentStatus = { $ne: "Paid" };
  }

  // Only admins may filter by arbitrary manager/customer.
  if (user.role === "admin") {
    if (query.managerId) filter.managerId = query.managerId;
    if (query.customerId) filter.customerId = query.customerId;
  }

  if (query.search) {
    const regex = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [
      { customerName: regex },
      { bookingNumber: regex },
      { "packageSnapshot.name": regex },
      { eventType: regex },
    ];
  }

  if (query.eventDateFrom || query.eventDateTo) {
    const dateFilter: Record<string, Date> = {};
    if (query.eventDateFrom) dateFilter.$gte = query.eventDateFrom;
    if (query.eventDateTo) dateFilter.$lte = query.eventDateTo;
    filter.eventDate = dateFilter;
  }

  const sortMap: Record<
    ListBookingsQuery["sort"],
    Record<string, 1 | -1>
  > = {
    newest: { createdAt: -1, _id: -1 },
    oldest: { createdAt: 1, _id: 1 },
    "event-date": { eventDate: 1, _id: 1 },
  };

  const [total, docs] = await Promise.all([
    bookings().countDocuments(filter),
    bookings()
      .find(filter)
      .sort(sortMap[query.sort])
      .skip(skip)
      .limit(limit)
      .toArray(),
  ]);

  return {
    data: docs.map((doc) => serializeBooking(doc, user)),
    pagination: buildPagination(page, limit, total),
  };
}

export async function getBookingDetail(
  id: string,
  user: AuthUser
): Promise<PublicBooking> {
  const doc = await bookings().findOne({ _id: toObjectId(id, "booking id") });
  if (!doc) throw ApiError.notFound("Booking not found.");

  assertCanAccessBooking(doc, user);

  const payment = await buildPaymentSummary(doc._id);
  return serializeBooking(doc, user, payment);
}

export async function createBookingIssue(
  admin: AuthUser,
  id: string,
  input: { type: BookingIssueType; description: string }
): Promise<PublicBooking> {
  const bookingId = toObjectId(id, "booking id");
  const booking = await bookings().findOne({ _id: bookingId });
  if (!booking) throw ApiError.notFound("Booking not found.");

  const now = new Date();
  const issue: BookingIssue = {
    id: new ObjectId(),
    type: input.type,
    description: input.description,
    status: "open",
    reportedBy: admin.id,
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
    resolutionNote: null,
  };

  await bookings().updateOne(
    { _id: bookingId },
    {
      $push: { issues: issue },
      $set: { updatedAt: now },
    }
  );

  await recordAudit({
    actorId: admin.id,
    action: "booking.issue_created",
    targetId: bookingId.toHexString(),
    details: { issueId: issue.id.toHexString(), type: issue.type },
  });

  const updated = await bookings().findOne({ _id: bookingId });
  if (!updated) throw ApiError.notFound("Booking not found.");
  const payment = await buildPaymentSummary(updated._id);
  return serializeBooking(updated, admin, payment);
}

export async function reportBookingIssue(
  reporter: AuthUser,
  id: string,
  input: { type: BookingIssueType; description: string }
): Promise<PublicBooking> {
  if (reporter.role !== "customer" && reporter.role !== "manager") {
    throw ApiError.forbidden("Only customers and catering managers may report booking issues.");
  }

  const bookingId = toObjectId(id, "booking id");
  const booking = await bookings().findOne({ _id: bookingId });
  if (!booking) throw ApiError.notFound("Booking not found.");
  assertCanAccessBooking(booking, reporter);

  const now = new Date();
  const issue: BookingIssue = {
    id: new ObjectId(),
    type: input.type,
    description: input.description,
    status: "open",
    reportedBy: reporter.id,
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
    resolutionNote: null,
  };

  await bookings().updateOne(
    { _id: bookingId },
    { $push: { issues: issue }, $set: { updatedAt: now } }
  );

  await recordAudit({
    actorId: reporter.id,
    action: "booking.issue_reported",
    targetId: bookingId.toHexString(),
    details: { issueId: issue.id.toHexString(), type: issue.type },
  });

  const updated = await bookings().findOne({ _id: bookingId });
  if (!updated) throw ApiError.notFound("Booking not found.");
  const payment = await buildPaymentSummary(updated._id);
  return serializeBooking(updated, reporter, payment);
}

export async function updateBookingIssue(
  admin: AuthUser,
  id: string,
  issueId: string,
  input: { status: BookingIssueStatus; resolutionNote?: string }
): Promise<PublicBooking> {
  const bookingId = toObjectId(id, "booking id");
  let issueObjectId: ObjectId;
  try {
    issueObjectId = new ObjectId(issueId);
  } catch {
    throw ApiError.badRequest("Invalid booking issue id.");
  }

  const now = new Date();
  const resolved =
    input.status === "resolved" || input.status === "dismissed";
  const setFields: Record<string, unknown> = {
    "issues.$[issue].status": input.status,
    "issues.$[issue].updatedAt": now,
    "issues.$[issue].resolvedAt": resolved ? now : null,
    "issues.$[issue].resolutionNote":
      input.resolutionNote?.trim() || null,
  };

  const result = await bookings().updateOne(
    { _id: bookingId, "issues.id": issueObjectId },
    { $set: { ...setFields, updatedAt: now } },
    { arrayFilters: [{ "issue.id": issueObjectId }] }
  );

  if (result.matchedCount === 0) {
    throw ApiError.notFound("Booking or issue not found.");
  }

  await recordAudit({
    actorId: admin.id,
    action: "booking.issue_updated",
    targetId: bookingId.toHexString(),
    details: {
      issueId: issueObjectId.toHexString(),
      status: input.status,
    },
  });

  const updated = await bookings().findOne({ _id: bookingId });
  if (!updated) throw ApiError.notFound("Booking not found.");
  const payment = await buildPaymentSummary(updated._id);
  return serializeBooking(updated, admin, payment);
}

export async function cancelBooking(
  id: string,
  user: AuthUser,
  reason?: string
): Promise<PublicBooking> {
  const bookingId = toObjectId(id, "booking id");
  const doc = await bookings().findOne({ _id: bookingId });
  if (!doc) throw ApiError.notFound("Booking not found.");

  assertCanAccessBooking(doc, user);

  if (user.role !== "admin" && doc.customerId !== user.id) {
    throw ApiError.forbidden("Only the customer can cancel this booking.");
  }

  if (doc.status !== "Pending") {
    throw ApiError.badRequest(
      "Only pending booking requests can be cancelled."
    );
  }

  const now = new Date();
  const updated = await bookings().findOneAndUpdate(
    { _id: bookingId, status: "Pending" },
    {
      $set: {
        status: "Cancelled",
        updatedAt: now,
      },
      $push: {
        statusHistory: {
          status: "Cancelled",
          changedAt: now,
          changedBy: user.id,
          note: reason?.trim() || "Booking cancelled by customer.",
        },
      },
    },
    { returnDocument: "after" }
  );

  if (!updated) {
    throw ApiError.conflict(
      "This booking can no longer be cancelled because its status changed."
    );
  }

  await notifyUser({
    userId: updated.managerId,
    type: "booking_cancelled",
    title: "Booking request cancelled",
    message: `${updated.customerName} cancelled the request for ${updated.packageSnapshot.name}.`,
    bookingId: updated._id,
  });

  return serializeBooking(updated, user);
}

export async function decideBooking(
  id: string,
  manager: AuthUser,
  action: "accept" | "reject",
  reason?: string
): Promise<PublicBooking> {
  const bookingId = toObjectId(id, "booking id");
  const doc = await bookings().findOne({ _id: bookingId });
  if (!doc) throw ApiError.notFound("Booking not found.");

  if (manager.role !== "admin" && doc.managerId !== manager.id) {
    throw ApiError.forbidden("You can only manage your own booking requests.");
  }

  if (doc.status !== "Pending") {
    throw ApiError.badRequest(
      "Only pending booking requests can be accepted or rejected."
    );
  }

  if (action === "reject" && !reason?.trim()) {
    throw ApiError.badRequest("Please provide a reason for rejecting the request.");
  }

  const now = new Date();
  const nextStatus: BookingStatus =
    action === "accept" ? "Confirmed" : "Rejected";

  const updated = await bookings().findOneAndUpdate(
    { _id: bookingId, status: "Pending" },
    {
      $set: {
        status: nextStatus,
        rejectionReason: action === "reject" ? (reason?.trim() ?? null) : null,
        updatedAt: now,
      },
      $push: {
        statusHistory: {
          status: nextStatus,
          changedAt: now,
          changedBy: manager.id,
          note:
            action === "accept"
              ? "Booking accepted by catering manager."
              : `Booking rejected: ${reason?.trim()}`,
        },
      },
    },
    { returnDocument: "after" }
  );

  if (!updated) {
    throw ApiError.conflict(
      "This booking request was already handled. Refresh to see its current status."
    );
  }

  await notifyUser({
    userId: updated.customerId,
    type: action === "accept" ? "booking_confirmed" : "booking_rejected",
    title: action === "accept" ? "Booking confirmed" : "Booking request rejected",
    message:
      action === "accept"
        ? `${updated.managerName} confirmed your booking for ${updated.packageSnapshot.name}. No payment is due until the event is completed.`
        : `${updated.managerName} rejected your booking request. Reason: ${reason?.trim()}`,
    bookingId: updated._id,
  });

  if (action === "accept") {
    await sendBookingAcceptedEmail(updated);
  } else {
    await sendBookingRejectedEmail(updated, reason?.trim() ?? "");
  }

  return serializeBooking(updated, manager);
}

export async function updateEventStatus(
  id: string,
  manager: AuthUser,
  requestedStatus: "Preparation" | "In Progress" | "Completed"
): Promise<PublicBooking> {
  const bookingId = toObjectId(id, "booking id");
  const doc = await bookings().findOne({ _id: bookingId });
  if (!doc) throw ApiError.notFound("Booking not found.");

  if (manager.role !== "admin" && doc.managerId !== manager.id) {
    throw ApiError.forbidden("You can only update your own events.");
  }

  const expected = nextEventStatus(doc.status);

  if (!expected) {
    throw ApiError.badRequest(
      `Events with status "${doc.status}" cannot be progressed.`
    );
  }

  if (requestedStatus !== expected) {
    throw ApiError.badRequest(
      `The next valid status is "${expected}". Events must progress one step at a time.`
    );
  }

  const now = new Date();
  const updated = await bookings().findOneAndUpdate(
    { _id: bookingId, status: doc.status },
    {
      $set: {
        status: requestedStatus,
        updatedAt: now,
      },
      $push: {
        statusHistory: {
          status: requestedStatus,
          changedAt: now,
          changedBy: manager.id,
          note:
            requestedStatus === "Completed"
              ? "Event completed. Customer payment is now available."
              : `Event moved to ${requestedStatus}.`,
        },
      },
    },
    { returnDocument: "after" }
  );

  if (!updated) {
    throw ApiError.conflict(
      "The event status changed while you were updating it. Refresh and try again."
    );
  }

  await notifyUser({
    userId: updated.customerId,
    type: "event_status",
    title:
      requestedStatus === "Completed"
        ? "Event completed — payment now available"
        : `Event update: ${requestedStatus}`,
    message:
      requestedStatus === "Completed"
        ? `${updated.managerName} marked your event for ${updated.packageSnapshot.name} as completed. You can now pay the full amount of ${updated.totalAmount} BDT.`
        : `${updated.managerName} updated your event for ${updated.packageSnapshot.name} to "${requestedStatus}".`,
    bookingId: updated._id,
  });

  if (requestedStatus === "Completed") {
    await sendEventCompletedEmail(updated);
  }

  return serializeBooking(updated, manager);
}

/** Used by payment verification to re-read the booking after a gateway update. */
export async function getBookingDocument(
  bookingId: ObjectId
): Promise<(BookingDocument & { _id: ObjectId }) | null> {
  return bookings().findOne({ _id: bookingId });
}

/** Statuses that represent a manager-approved booking. */
const APPROVED_BOOKING_STATUSES: readonly BookingStatus[] = [
  "Confirmed",
  "Preparation",
  "In Progress",
  "Completed",
];

/**
 * Generates an official PDF confirmation from the stored booking and its
 * immutable package snapshot. Only the owning customer may download it, and
 * only after the manager has approved the request.
 */
export async function generateBookingPdf(
  id: string,
  user: AuthUser
): Promise<{ filename: string; buffer: Buffer }> {
  if (user.role !== "customer") {
    throw ApiError.forbidden("Only the customer who made this booking can download its confirmation.");
  }

  const doc = await getBookingDocument(toObjectId(id, "booking id"));
  if (!doc) throw ApiError.notFound("Booking not found.");

  if (doc.customerId !== user.id) {
    throw ApiError.forbidden("You do not have access to this booking.");
  }

  if (!APPROVED_BOOKING_STATUSES.includes(doc.status)) {
    throw ApiError.conflict(
      "A confirmation PDF is available only for approved bookings."
    );
  }

  const buffer = await renderBookingConfirmationPdf(doc, new Date());
  return {
    filename: `CaterPro-Booking-${doc.bookingNumber}.pdf`,
    buffer,
  };
}
