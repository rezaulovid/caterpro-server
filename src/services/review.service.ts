import { ObjectId, type Filter } from "mongodb";
import { bookings, reviews } from "../db/collections.js";
import { ApiError } from "../lib/http.js";
import { toObjectId } from "../lib/ids.js";
import { notifyUser } from "../lib/notifications.js";
import { buildPagination, getPagination } from "../lib/pagination.js";
import type {
  AuthUser,
  ReviewDocument,
  ReviewStatus,
} from "../types/models.js";
import type { CreateReviewInput } from "../validators/booking.js";

export interface PublicReview {
  id: string;
  customerName: string;
  profileImage: string | null;
  eventType: string;
  rating: number;
  review: string;
  approvalStatus: ReviewStatus;
  packageId: string;
  managerId: string;
  createdAt: Date;
}

function serializeReview(doc: ReviewDocument & { _id: ObjectId }): PublicReview {
  return {
    id: doc._id.toHexString(),
    customerName: doc.customerName,
    profileImage: doc.profileImage ?? null,
    eventType: doc.eventType,
    rating: doc.rating,
    review: doc.review,
    approvalStatus: doc.approvalStatus,
    packageId: doc.packageId.toHexString(),
    managerId: doc.managerId,
    createdAt: doc.createdAt,
  };
}

export async function listReviews(
  query: {
    page: number;
    limit: number;
    status: "approved" | "pending" | "rejected" | "all";
    packageId?: string;
    managerId?: string;
  }
): Promise<{
  data: PublicReview[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const { page, limit, skip } = getPagination(query.page, query.limit);
  const filter: Filter<ReviewDocument> = {};

  if (query.status !== "all") {
    filter.approvalStatus = query.status;
  }

  if (query.packageId) {
    filter.packageId = toObjectId(query.packageId, "package id");
  }

  if (query.managerId) {
    filter.managerId = query.managerId;
  }

  const [total, docs] = await Promise.all([
    reviews().countDocuments(filter),
    reviews()
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
  ]);

  return {
    data: docs.map(serializeReview),
    pagination: buildPagination(page, limit, total),
  };
}

export async function createReview(
  customer: AuthUser,
  input: CreateReviewInput
): Promise<PublicReview> {
  const bookingId = toObjectId(input.bookingId, "booking id");
  const booking = await bookings().findOne({
    _id: bookingId,
    customerId: customer.id,
  });

  if (!booking) {
    throw ApiError.notFound("Booking not found.");
  }

  if (booking.status !== "Completed") {
    throw ApiError.badRequest(
      "You can only review a catering service after the event is completed."
    );
  }

  const existing = await reviews().findOne({ bookingId });
  if (existing) {
    throw ApiError.conflict("You have already reviewed this booking.");
  }

  const now = new Date();
  const doc: ReviewDocument = {
    _id: new ObjectId(),
    bookingId,
    packageId: booking.packageId,
    managerId: booking.managerId,
    customerId: customer.id,
    customerName: booking.customerName,
    profileImage: customer.image,
    eventType: booking.eventType,
    rating: input.rating,
    review: input.review,
    approvalStatus: "pending",
    createdAt: now,
    updatedAt: now,
  };

  await reviews().insertOne(doc);

  await notifyUser({
    userId: doc.managerId,
    type: "review_received",
    title: "New customer review",
    message: `${doc.customerName} left a ${doc.rating}-star review for ${booking.packageSnapshot.name}. It will appear publicly after moderation.`,
    bookingId,
  });

  return serializeReview(doc);
}

export async function listMyReviews(
  customerId: string
): Promise<PublicReview[]> {
  const docs = await reviews()
    .find({ customerId })
    .sort({ createdAt: -1 })
    .toArray();

  return docs.map(serializeReview);
}

export async function listManagerReviews(
  managerId: string
): Promise<PublicReview[]> {
  const docs = await reviews()
    .find({ managerId })
    .sort({ createdAt: -1 })
    .toArray();

  return docs.map(serializeReview);
}

export async function moderateReview(
  id: string,
  status: ReviewStatus
): Promise<PublicReview> {
  const reviewId = toObjectId(id, "review id");
  const updated = await reviews().findOneAndUpdate(
    { _id: reviewId },
    { $set: { approvalStatus: status, updatedAt: new Date() } },
    { returnDocument: "after" }
  );

  if (!updated) throw ApiError.notFound("Review not found.");
  return serializeReview(updated);
}
