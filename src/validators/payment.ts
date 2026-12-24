import { z } from "zod";
import { objectIdSchema, paginationQuerySchema } from "./common.js";

export const TRANSACTION_STATUS_VALUES = [
  "Pending",
  "Paid",
  "Failed",
  "Refunded",
] as const;

export const initiatePaymentSchema = z.object({
  bookingId: objectIdSchema,
});

export const refundPaymentSchema = z.object({
  gatewayRefundReference: z
    .string()
    .trim()
    .min(6)
    .max(128)
    .optional(),
  reason: z.string().trim().min(3).max(500),
});

export const listPaymentsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(TRANSACTION_STATUS_VALUES).optional(),
  search: z.string().trim().max(120).optional(),
  managerId: z.string().trim().max(64).optional(),
  bookingId: z.string().trim().max(64).optional(),
  paymentMethod: z.string().trim().min(1).max(80).optional(),
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
  sort: z.enum(["newest", "oldest", "amount-desc", "amount-asc"]).default("newest"),
}).refine(
  ({ dateFrom, dateTo }) => !dateFrom || !dateTo || dateFrom <= dateTo,
  {
    path: ["dateTo"],
    message: "End date must be on or after start date.",
  }
);
