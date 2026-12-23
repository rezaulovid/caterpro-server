import { z } from "zod";
import {
  imageUrlSchema,
  objectIdSchema,
  paginationQuerySchema,
} from "./common.js";

export const menuItemInputSchema = z.object({
  name: z.string().trim().min(2, "Menu item name is required.").max(120),
  description: z.string().trim().max(500).optional().default(""),
  foodCategory: z
    .string()
    .trim()
    .min(2, "Food category is required.")
    .max(60),
  image: z.union([imageUrlSchema, z.literal("")]).optional(),
});

const packageBaseSchema = z.object({
  name: z.string().trim().min(3, "Package name is required.").max(120),
  description: z
    .string()
    .trim()
    .min(20, "Description must be at least 20 characters.")
    .max(5000),
  categoryId: objectIdSchema,
  image: imageUrlSchema,
  gallery: z.array(imageUrlSchema).max(10).optional().default([]),
  pricePerPerson: z.coerce
    .number()
    .positive("Price per person must be greater than zero.")
    .max(1_000_000),
  minimumGuests: z.coerce
    .number()
    .int()
    .min(1, "Minimum guests must be at least 1.")
    .max(100_000),
  menuItems: z
    .array(menuItemInputSchema)
    .min(1, "Add at least one menu item.")
    .max(60),
  additionalInfo: z.string().trim().max(3000).optional().default(""),
  isVisible: z.boolean().optional().default(true),
  featured: z.boolean().optional().default(false),
});

export const createPackageSchema = packageBaseSchema;

/**
 * Updates are explicit rather than `.partial()` so no defaults are applied to
 * omitted fields. `featured` is accepted here but only honoured for admins.
 */
export const updatePackageSchema = z.object({
  name: z.string().trim().min(3).max(120).optional(),
  description: z.string().trim().min(20).max(5000).optional(),
  categoryId: objectIdSchema.optional(),
  image: imageUrlSchema.optional(),
  gallery: z.array(imageUrlSchema).max(10).optional(),
  pricePerPerson: z.coerce.number().positive().max(1_000_000).optional(),
  minimumGuests: z.coerce.number().int().min(1).max(100_000).optional(),
  menuItems: z.array(menuItemInputSchema).min(1).max(60).optional(),
  additionalInfo: z.string().trim().max(3000).optional(),
  isVisible: z.boolean().optional(),
  featured: z.boolean().optional(),
  /** Admin-only moderation state; ignored for manager requests. */
  status: z.enum(["draft", "published", "archived"]).optional(),
});

export const listPackagesQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  category: z.string().trim().max(120).optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  sort: z
    .enum([
      "price-asc",
      "price-desc",
      "price_asc",
      "price_desc",
      "low",
      "high",
      "newest",
      "name",
    ])
    .default("newest")
    .transform((value) => {
      if (value === "price_asc" || value === "low") return "price-asc";
      if (value === "price_desc" || value === "high") return "price-desc";
      return value;
    }),
  featured: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "true")),
  managerId: z.string().trim().max(64).optional(),
  includeHidden: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
  /** Admin moderation filters (ignored unless `includeHidden=true`). */
  visibility: z.enum(["visible", "hidden"]).optional(),
  status: z.enum(["draft", "published", "archived"]).optional(),
}).refine(
  ({ minPrice, maxPrice }) =>
    minPrice === undefined ||
    maxPrice === undefined ||
    minPrice <= maxPrice,
  {
    path: ["maxPrice"],
    message: "Maximum price must be greater than or equal to minimum price.",
  }
);

export type CreatePackageInput = z.infer<typeof createPackageSchema>;
export type UpdatePackageInput = z.infer<typeof updatePackageSchema>;
export type ListPackagesQuery = z.infer<typeof listPackagesQuerySchema>;
