import { z } from "zod";
import { objectIdSchema, paginationQuerySchema } from "./common.js";
import { PAYMENT_STATUS_VALUES } from "./booking.js";

export const TRANSACTION_STATUS_VALUES = [
  "Pending",
  "Paid",
  "Failed",
  "Refunded",
] as const;

export const initiatePaymentSchema = z.object({
  bookingId: objectIdSchema,
});

export const listPaymentsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(TRANSACTION_STATUS_VALUES).optional(),
  bookingStatus: z.enum(PAYMENT_STATUS_VALUES).optional(),
  search: z.string().trim().max(120).optional(),
  managerId: z.string().trim().max(64).optional(),
  bookingId: z.string().trim().max(64).optional(),
  sort: z.enum(["newest", "oldest", "amount-desc", "amount-asc"]).default("newest"),
});
