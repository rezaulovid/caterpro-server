import { z } from "zod";
import { objectIdSchema, paginationQuerySchema } from "./common.js";

export const BOOKING_STATUS_VALUES = [
  "Pending",
  "Confirmed",
  "Preparation",
  "In Progress",
  "Completed",
  "Rejected",
  "Cancelled",
] as const;

export const PAYMENT_STATUS_VALUES = [
  "Unpaid",
  "Pending",
  "Paid",
  "Failed",
  "Refunded",
] as const;

export const createBookingSchema = z.object({
  packageId: objectIdSchema,
  eventType: z.string().trim().min(2, "Event type is required.").max(80),
  eventDate: z.coerce
    .date()
    .refine(
      (date) => date.getTime() > Date.now(),
      "Event date must be in the future."
    ),
  location: z.string().trim().min(5, "Event location is required.").max(300),
  guestCount: z.coerce
    .number()
    .int()
    .min(1, "Guest count must be at least 1.")
    .max(100_000),
  specialInstructions: z.string().trim().max(2000).optional().default(""),
});

export const listBookingsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(BOOKING_STATUS_VALUES).optional(),
  /** Comma-separated statuses used by the manager events workflow. */
  statuses: z.string().trim().max(200).optional(),
  paymentStatus: z.enum(PAYMENT_STATUS_VALUES).optional(),
  search: z.string().trim().max(120).optional(),
  managerId: z.string().trim().max(64).optional(),
  customerId: z.string().trim().max(64).optional(),
  eventDateFrom: z.coerce.date().optional(),
  eventDateTo: z.coerce.date().optional(),
  awaitingPayment: z.enum(["true", "false"]).optional(),
  /**
   * Event workflow group used by the manager Events tabs:
   * `upcoming` = Confirmed + Preparation, `ongoing` = In Progress,
   * `completed` = Completed.
   */
  stage: z.enum(["upcoming", "ongoing", "completed"]).optional(),
  sort: z.enum(["newest", "oldest", "event-date"]).default("newest"),
});

export const cancelBookingSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const bookingDecisionSchema = z.object({
  action: z.enum(["accept", "reject"]),
  reason: z.string().trim().max(500).optional(),
});

export const updateBookingStatusSchema = z.object({
  status: z.enum(["Preparation", "In Progress", "Completed"]),
});

export const createReviewSchema = z.object({
  bookingId: objectIdSchema,
  rating: z.coerce.number().int().min(1).max(5),
  review: z
    .string()
    .trim()
    .min(10, "Please write at least 10 characters.")
    .max(2000),
});

export const createBookingIssueSchema = z.object({
  type: z.enum([
    "customer_complaint",
    "manager_complaint",
    "fraud",
    "payment",
    "other",
  ]),
  description: z.string().trim().min(3).max(2000),
});

export const updateReviewApprovalSchema = z.object({
  status: z.enum(["approved", "pending", "rejected"]),
});

export type CreateBookingInput = z.infer<typeof createBookingSchema>;
export type ListBookingsQuery = z.infer<typeof listBookingsQuerySchema>;
export type CreateReviewInput = z.infer<typeof createReviewSchema>;
