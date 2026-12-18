import { z } from "zod";
import { imageUrlSchema } from "./common.js";

export const updateProfileSchema = z.object({
  name: z.string().trim().min(2, "Name is required.").max(120).optional(),
  image: z.union([imageUrlSchema, z.literal("")]).optional(),
  phone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(300).optional(),

  // Manager business fields (ignored for non-managers).
  businessName: z.string().trim().min(2).max(160).optional(),
  businessDescription: z.string().trim().max(2000).optional(),
  contactNumber: z.string().trim().max(40).optional(),
  businessAddress: z.string().trim().max(300).optional(),
  businessImage: z.union([imageUrlSchema, z.literal("")]).optional(),
});
