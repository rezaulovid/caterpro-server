import type { Collection } from "mongodb";
import { getDb } from "./mongo.js";
import type {
  AuditLogDocument,
  BookingDocument,
  CategoryDocument,
  ContactInquiryDocument,
  EmailDeliveryDocument,
  ManagerProfileDocument,
  NotificationDocument,
  PackageDocument,
  ReviewDocument,
  TransactionDocument,
  UserDocument,
  WishlistDocument,
} from "../types/models.js";

/**
 * Typed collection accessors.
 *
 * `user` is the BetterAuth-managed collection; the API only reads it and
 * updates profile/role fields, never credentials.
 */
export const users = (): Collection<UserDocument> =>
  getDb().collection<UserDocument>("user");

export const managerProfiles = (): Collection<ManagerProfileDocument> =>
  getDb().collection<ManagerProfileDocument>("managerProfiles");

export const categories = (): Collection<CategoryDocument> =>
  getDb().collection<CategoryDocument>("categories");

export const packages = (): Collection<PackageDocument> =>
  getDb().collection<PackageDocument>("packages");

export const bookings = (): Collection<BookingDocument> =>
  getDb().collection<BookingDocument>("bookings");

export const transactions = (): Collection<TransactionDocument> =>
  getDb().collection<TransactionDocument>("transactions");

export const reviews = (): Collection<ReviewDocument> =>
  getDb().collection<ReviewDocument>("reviews");

export const notifications = (): Collection<NotificationDocument> =>
  getDb().collection<NotificationDocument>("notifications");

export const auditLogs = (): Collection<AuditLogDocument> =>
  getDb().collection<AuditLogDocument>("auditLogs");

export const contactInquiries = (): Collection<ContactInquiryDocument> =>
  getDb().collection<ContactInquiryDocument>("contactInquiries");

export const wishlists = (): Collection<WishlistDocument> =>
  getDb().collection<WishlistDocument>("wishlists");

export const emailDeliveries = (): Collection<EmailDeliveryDocument> =>
  getDb().collection<EmailDeliveryDocument>("emailDeliveries");
