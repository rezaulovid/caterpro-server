import { contactInquiries } from "../db/collections.js";
import type { ContactInquiryDocument } from "../types/models.js";
import type { ContactInquiryInput } from "../validators/contact.js";

export interface CreatedContactInquiry {
  id: string;
  receivedAt: string;
}

export async function createContactInquiry(
  input: ContactInquiryInput
): Promise<CreatedContactInquiry> {
  const createdAt = new Date();
  const document: Omit<ContactInquiryDocument, "_id"> = {
    ...input,
    phone: input.phone ?? null,
    createdAt,
  };
  const result = await contactInquiries().insertOne(document);

  return {
    id: result.insertedId.toHexString(),
    receivedAt: createdAt.toISOString(),
  };
}
