import { z } from "zod";
import { paginationQuerySchema } from "./common.js";

export const APPROVAL_STATUS_VALUES = [
  "pending",
  "approved",
  "rejected",
] as const;

export const adminUserListQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  role: z.enum(["customer", "manager", "admin"]).optional(),
  isActive: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "true")),
});

export const managerListQuerySchema = adminUserListQuerySchema.extend({
  approvalStatus: z.enum(APPROVAL_STATUS_VALUES).optional(),
});

export const changeRoleSchema = z.object({
  role: z.enum(["customer", "manager", "admin"]),
});

export const changeUserStatusSchema = z.object({
  isActive: z.boolean(),
});

export const managerApprovalSchema = z.object({
  status: z.enum(APPROVAL_STATUS_VALUES),
});

export const managerApproveAliasSchema = z.object({
  approved: z.boolean().optional().default(true),
});

export const packageVisibilitySchema = z.object({
  isVisible: z.boolean(),
  status: z.enum(["draft", "published", "archived"]).optional(),
});

export const analyticsRangeQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(12).default(12),
});

export const notificationListQuerySchema = paginationQuerySchema;

export const updateBookingIssueSchema = z.object({
  status: z.enum(["open", "investigating", "resolved", "dismissed"]),
  resolutionNote: z.string().trim().max(1000).optional(),
});

export const assistantChatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(4000),
      })
    )
    .min(1, "Send at least one message.")
    .max(20),
});
