import { z } from "zod";
import { paginationQuerySchema } from "./common.js";

export const adminUserListQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  role: z.enum(["customer", "manager", "admin"]).optional(),
  isActive: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "true")),
});

export const changeRoleSchema = z.object({
  role: z.enum(["customer", "manager", "admin"]),
});

export const changeUserStatusSchema = z.object({
  isActive: z.boolean(),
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
