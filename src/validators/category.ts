import { z } from "zod";
import { imageUrlSchema, paginationQuerySchema } from "./common.js";

export const createCategorySchema = z.object({
  name: z.string().trim().min(2, "Category name is required.").max(80),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers and hyphens.")
    .max(80)
    .optional(),
  description: z.string().trim().min(5, "Description is required.").max(500),
  image: z.union([imageUrlSchema, z.literal("")]).optional(),
  icon: z.string().trim().max(40).optional(),
  isActive: z.boolean().optional().default(true),
});

export const updateCategorySchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers and hyphens.")
    .max(80)
    .optional(),
  description: z.string().trim().min(5).max(500).optional(),
  image: z.union([imageUrlSchema, z.literal("")]).optional(),
  icon: z.string().trim().max(40).optional(),
  isActive: z.boolean().optional(),
});

export const listCategoriesQuerySchema = z.object({
  includeInactive: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
});

export const listReviewsQuerySchema = paginationQuerySchema.extend({
  status: z
    .enum(["approved", "pending", "rejected", "all"])
    .default("approved"),
  packageId: z.string().trim().max(64).optional(),
  managerId: z.string().trim().max(64).optional(),
});

export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
