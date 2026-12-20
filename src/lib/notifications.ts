import { ObjectId } from "mongodb";
import type { ObjectId as ObjectIdType } from "mongodb";
import { notifications } from "../db/collections.js";

export async function notifyUser(input: {
  userId: string;
  type: string;
  title: string;
  message: string;
  bookingId?: ObjectIdType | null;
}): Promise<void> {
  try {
    await notifications().insertOne({
      _id: new ObjectId(),
      userId: input.userId,
      type: input.type,
      title: input.title,
      message: input.message,
      bookingId: input.bookingId ?? null,
      isRead: false,
      createdAt: new Date(),
    });
  } catch (error) {
    // Notifications must never break the business operation that triggered them.
    console.error("[notifications] Failed to create notification:", error);
  }
}
