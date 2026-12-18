import { z } from "zod";

export const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{24}$/i, "Enter a valid id.");

export const imageUrlSchema = z
  .string()
  .trim()
  .min(1, "An image is required.")
  .max(2048)
  .refine(
    (value) => /^https?:\/\//i.test(value) || value.startsWith("/"),
    "Enter a valid image URL or path."
  );

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

export const optionalImageSchema = z
  .union([imageUrlSchema, z.literal("")])
  .optional();
