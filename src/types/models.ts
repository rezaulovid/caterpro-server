import type { ObjectId } from "mongodb";

/** Platform roles. BetterAuth users default to `customer` until an admin approves otherwise. */
export type Role = "customer" | "manager" | "admin";

/**
 * Approval state for catering manager accounts. Managers promoted through the
 * admin users API start as `pending`; legacy manager records without the field
 * are treated as already approved.
 */
export type ManagerApprovalStatus = "pending" | "approved" | "rejected";

/** Lifecycle of a booking request / event. */
export type BookingStatus =
  | "Pending"
  | "Confirmed"
  | "Preparation"
  | "In Progress"
  | "Completed"
  | "Rejected"
  | "Cancelled";

/** Payment state kept on the booking for quick dashboard queries. */
export type PaymentStatus = "Unpaid" | "Pending" | "Paid" | "Failed" | "Refunded";

/** State of an individual payment attempt. */
export type TransactionStatus = "Pending" | "Paid" | "Failed" | "Refunded";

/** Moderation state of a customer review. */
export type ReviewStatus = "pending" | "approved" | "rejected";

/** Visibility state of a catering package. */
export type PackageStatus = "draft" | "published" | "archived";

/**
 * BetterAuth-managed user document.
 *
 * BetterAuth's MongoDB adapter stores users in the `user` collection with the
 * platform id in `_id`. `role`, `phone` and `address` are additional fields
 * configured on the BetterAuth instance.
 */
export interface UserDocument {
  _id: ObjectId;
  id?: string;
  name: string;
  email: string;
  emailVerified?: boolean;
  image?: string | null;
  role?: Role | string;
  phone?: string | null;
  address?: string | null;
  isActive?: boolean;
  banned?: boolean;
  /** Set when an account is promoted to `manager`; missing means approved. */
  managerApprovalStatus?: ManagerApprovalStatus | string | null;
  managerApprovedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/** Catering business profile, one per manager. */
export interface ManagerProfileDocument {
  _id: ObjectId;
  userId: string;
  businessName: string;
  description: string;
  contactNumber?: string | null;
  address?: string | null;
  image?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CategoryDocument {
  _id: ObjectId;
  name: string;
  slug: string;
  description: string;
  image?: string | null;
  icon?: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** Menu items are embedded in a package; there is no separate menu collection. */
export interface MenuItem {
  id: string;
  name: string;
  description: string;
  foodCategory: string;
  image?: string | null;
}

export interface PackageDocument {
  _id: ObjectId;
  managerId: string;
  name: string;
  description: string;
  categoryId: ObjectId;
  /** Denormalised for fast public reads and stable booking snapshots. */
  categoryName: string;
  categorySlug: string;
  image: string;
  gallery: string[];
  pricePerPerson: number;
  minimumGuests: number;
  menuItems: MenuItem[];
  additionalInfo: string;
  featured: boolean;
  isVisible: boolean;
  status: PackageStatus;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Immutable snapshot of the package at booking time. This keeps historical
 * bookings intact when a manager edits or archives a package.
 */
export interface BookingPackageSnapshot {
  packageId: string;
  name: string;
  description: string;
  image: string;
  categoryName: string;
  categorySlug: string;
  pricePerPerson: number;
  minimumGuests: number;
  menuItems: MenuItem[];
}

export interface BookingStatusEntry {
  status: BookingStatus;
  changedAt: Date;
  changedBy: string;
  note?: string;
}

export type BookingIssueType =
  | "customer_complaint"
  | "manager_complaint"
  | "fraud"
  | "payment"
  | "other";

export type BookingIssueStatus =
  | "open"
  | "investigating"
  | "resolved"
  | "dismissed";

export interface BookingIssue {
  id: ObjectId;
  type: BookingIssueType;
  description: string;
  status: BookingIssueStatus;
  reportedBy: string;
  createdAt: Date;
  updatedAt: Date;
  resolvedAt: Date | null;
  resolutionNote: string | null;
}

export interface BookingDocument {
  _id: ObjectId;
  bookingNumber: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  managerId: string;
  managerName: string;
  packageId: ObjectId;
  packageSnapshot: BookingPackageSnapshot;
  eventType: string;
  eventDate: Date;
  location: string;
  guestCount: number;
  specialInstructions: string;
  totalAmount: number;
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  rejectionReason: string | null;
  statusHistory: BookingStatusEntry[];
  issues?: BookingIssue[];
  createdAt: Date;
  updatedAt: Date;
}

export interface TransactionDocument {
  _id: ObjectId;
  transactionId: string;
  bookingId: ObjectId;
  bookingNumber: string;
  customerId: string;
  customerName: string;
  managerId: string;
  managerName: string;
  amount: number;
  currency: string;
  paymentMethod: string;
  status: TransactionStatus;
  gatewaySessionKey?: string | null;
  gatewayUrl?: string | null;
  gatewayValidationId?: string | null;
  gatewayResponse?: unknown;
  failureReason?: string | null;
  paidAt?: Date | null;
  refundStatus?: "not_requested" | "requested" | "verified";
  refundReference?: string | null;
  refundRequestedAt?: Date | null;
  refundVerifiedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReviewDocument {
  _id: ObjectId;
  bookingId: ObjectId;
  packageId: ObjectId;
  managerId: string;
  customerId: string;
  customerName: string;
  profileImage?: string | null;
  eventType: string;
  rating: number;
  review: string;
  approvalStatus: ReviewStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface NotificationDocument {
  _id: ObjectId;
  userId: string;
  type: string;
  title: string;
  message: string;
  bookingId?: ObjectId | null;
  isRead: boolean;
  createdAt: Date;
}

export interface AuditLogDocument {
  _id: ObjectId;
  actorId: string;
  action: string;
  targetId: string;
  details: Record<string, unknown>;
  createdAt: Date;
}

/** A customer's saved catering package (unique per customer + package). */
export interface WishlistDocument {
  _id: ObjectId;
  userId: string;
  packageId: ObjectId;
  createdAt: Date;
}

/** Delivery ledger used to prevent duplicate transactional emails. */
export interface EmailDeliveryDocument {
  _id: ObjectId;
  dedupeKey: string;
  userId: string;
  email: string;
  type: string;
  subject: string;
  bookingId?: ObjectId | null;
  status: "pending" | "sent" | "failed";
  error?: string | null;
  sentAt?: Date | null;
  createdAt: Date;
}

/** Public contact form inquiries, stored without sending email automatically. */
export interface ContactInquiryDocument {
  _id: ObjectId;
  name: string;
  email: string;
  phone: string | null;
  subject: string;
  message: string;
  createdAt: Date;
}

/** Verified identity attached to an authenticated request. */
export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  image: string | null;
}
