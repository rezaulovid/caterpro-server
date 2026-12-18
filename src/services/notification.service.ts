import type { ObjectId } from "mongodb";
import { notifications } from "../db/collections.js";
import { ApiError } from "../lib/http.js";
import { toObjectId } from "../lib/ids.js";
import { buildPagination, getPagination } from "../lib/pagination.js";
import type { NotificationDocument } from "../types/models.js";

export interface PublicNotification {
  id: string;
  type: string;
  title: string;
  message: string;
  bookingId: string | null;
  isRead: boolean;
  createdAt: Date;
}

function serializeNotification(
  doc: NotificationDocument & { _id: ObjectId }
): PublicNotification {
  return {
    id: doc._id.toHexString(),
    type: doc.type,
    title: doc.title,
    message: doc.message,
    bookingId: doc.bookingId ? doc.bookingId.toHexString() : null,
    isRead: doc.isRead,
    createdAt: doc.createdAt,
  };
}

export async function listNotifications(
  userId: string,
  query: { page: number; limit: number }
): Promise<{
  data: PublicNotification[];
  unreadCount: number;
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const { page, limit, skip } = getPagination(query.page, query.limit);

  const [total, unreadCount, docs] = await Promise.all([
    notifications().countDocuments({ userId }),
    notifications().countDocuments({ userId, isRead: false }),
    notifications()
      .find({ userId })
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
  ]);

  return {
    data: docs.map(serializeNotification),
    unreadCount,
    pagination: buildPagination(page, limit, total),
  };
}

export async function markNotificationRead(
  id: string,
  userId: string
): Promise<PublicNotification> {
  const notificationId = toObjectId(id, "notification id");
  const updated = await notifications().findOneAndUpdate(
    { _id: notificationId, userId },
    { $set: { isRead: true } },
    { returnDocument: "after" }
  );

  if (!updated) throw ApiError.notFound("Notification not found.");
  return serializeNotification(updated);
}

export async function markAllNotificationsRead(
  userId: string
): Promise<{ modified: number }> {
  const result = await notifications().updateMany(
    { userId, isRead: false },
    { $set: { isRead: true } }
  );

  return { modified: result.modifiedCount };
}
