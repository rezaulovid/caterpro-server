import { getDb } from "./mongo.js";

/**
 * Creates the indexes required for correct, fast queries.
 *
 * `createIndexes` is idempotent, so this runs safely on every boot.
 */
export async function ensureIndexes(): Promise<void> {
  const db = getDb();

  await Promise.all([
    db.collection("user").createIndexes([
      { key: { email: 1 }, name: "user_email_unique", unique: true },
      { key: { role: 1 }, name: "user_role" },
      { key: { isActive: 1 }, name: "user_is_active" },
    ]),

    db.collection("managerProfiles").createIndexes([
      { key: { userId: 1 }, name: "manager_profile_user_unique", unique: true },
    ]),

    db.collection("categories").createIndexes([
      { key: { slug: 1 }, name: "category_slug_unique", unique: true },
      { key: { isActive: 1 }, name: "category_active" },
    ]),

    db.collection("packages").createIndexes([
      { key: { name: "text", description: "text" }, name: "package_text" },
      { key: { managerId: 1 }, name: "package_manager" },
      { key: { categoryId: 1 }, name: "package_category" },
      { key: { pricePerPerson: 1 }, name: "package_price" },
      { key: { featured: 1 }, name: "package_featured" },
      {
        key: { isVisible: 1, status: 1 },
        name: "package_visibility",
      },
      { key: { createdAt: -1 }, name: "package_created" },
    ]),

    db.collection("bookings").createIndexes([
      {
        key: { bookingNumber: 1 },
        name: "booking_number_unique",
        unique: true,
      },
      { key: { customerId: 1, createdAt: -1 }, name: "booking_customer" },
      { key: { managerId: 1, createdAt: -1 }, name: "booking_manager" },
      { key: { status: 1 }, name: "booking_status" },
      { key: { paymentStatus: 1 }, name: "booking_payment_status" },
      { key: { eventDate: 1 }, name: "booking_event_date" },
      { key: { packageId: 1 }, name: "booking_package" },
      { key: { "issues.status": 1 }, name: "booking_issue_status" },
    ]),

    db.collection("transactions").createIndexes([
      {
        key: { transactionId: 1 },
        name: "transaction_id_unique",
        unique: true,
      },
      { key: { bookingId: 1 }, name: "transaction_booking" },
      { key: { customerId: 1, createdAt: -1 }, name: "transaction_customer" },
      { key: { managerId: 1, createdAt: -1 }, name: "transaction_manager" },
      { key: { status: 1 }, name: "transaction_status" },
      { key: { refundStatus: 1 }, name: "transaction_refund_status" },
      {
        key: { bookingId: 1 },
        name: "transaction_one_paid_per_booking",
        unique: true,
        partialFilterExpression: { status: "Paid" },
      },
    ]),

    db.collection("reviews").createIndexes([
      {
        key: { bookingId: 1 },
        name: "review_booking_unique",
        unique: true,
      },
      { key: { packageId: 1 }, name: "review_package" },
      { key: { managerId: 1 }, name: "review_manager" },
      {
        key: { approvalStatus: 1, createdAt: -1 },
        name: "review_moderation",
      },
    ]),

    db.collection("notifications").createIndexes([
      { key: { userId: 1, createdAt: -1 }, name: "notification_user" },
      { key: { userId: 1, isRead: 1 }, name: "notification_unread" },
    ]),

    db.collection("auditLogs").createIndexes([
      { key: { createdAt: -1 }, name: "audit_created" },
      { key: { actorId: 1 }, name: "audit_actor" },
      { key: { targetId: 1 }, name: "audit_target" },
    ]),

    db.collection("contactInquiries").createIndexes([
      { key: { createdAt: -1 }, name: "contact_inquiry_created_at" },
    ]),

    db.collection("wishlists").createIndexes([
      {
        key: { userId: 1, packageId: 1 },
        name: "wishlist_user_package_unique",
        unique: true,
      },
      { key: { userId: 1, createdAt: -1 }, name: "wishlist_user_created" },
    ]),

    db.collection("emailDeliveries").createIndexes([
      {
        key: { dedupeKey: 1 },
        name: "email_delivery_dedupe_unique",
        unique: true,
      },
      { key: { createdAt: -1 }, name: "email_delivery_created" },
    ]),
  ]);

  console.info("[db] Indexes ensured");
}

