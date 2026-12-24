import { createHash, timingSafeEqual } from "node:crypto";
import { ObjectId, type Filter } from "mongodb";
import { env } from "../config/env.js";
import { bookings, transactions, users } from "../db/collections.js";
import { getMongoClient } from "../db/mongo.js";
import { ApiError } from "../lib/http.js";
import { generateTransactionId, toObjectId } from "../lib/ids.js";
import { sendPaymentCompletedEmail } from "../lib/booking-emails.js";
import { notifyUser } from "../lib/notifications.js";
import { recordAudit } from "../lib/audit.js";
import { buildPagination, getPagination } from "../lib/pagination.js";
import { escapeRegex } from "../lib/text.js";
import type {
  AuthUser,
  BookingDocument,
  BookingPackageSnapshot,
  TransactionDocument,
} from "../types/models.js";
import type { listPaymentsQuerySchema } from "../validators/payment.js";
import type { z } from "zod";

type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>;

export interface PublicTransaction {
  id: string;
  transactionId: string;
  bookingId: string;
  bookingNumber: string;
  packageName: string | null;
  customer: { id: string; name: string };
  manager: { id: string; name: string };
  amount: number;
  currency: string;
  paymentMethod: string;
  status: TransactionDocument["status"];
  failureReason: string | null;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminPaymentDetail extends PublicTransaction {
  customer: PublicTransaction["customer"] & { email: string | null };
  booking: {
    id: string;
    eventType: string;
    eventDate: Date;
    location: string;
    guestCount: number;
    totalAmount: number;
    status: BookingDocument["status"];
    paymentStatus: BookingDocument["paymentStatus"];
  } | null;
  package: Pick<
    BookingPackageSnapshot,
    | "packageId"
    | "name"
    | "description"
    | "image"
    | "categoryName"
    | "categorySlug"
    | "pricePerPerson"
    | "minimumGuests"
  > | null;
  gatewayVerification: {
    result: "Verified" | "Pending" | "Not verified";
    validationId: string | null;
    transactionReference: string | null;
    status: string | null;
    verifiedAt: Date | null;
  };
}

export interface InitiatePaymentResult {
  transactionId: string;
  gatewayUrl: string;
  amount: number;
  currency: string;
}

function gatewayBaseUrl(): string {
  const baseUrl =
    env.payment.gatewayBaseUrl ??
    (env.payment.isLive
      ? "https://securepay.sslcommerz.com"
      : "https://sandbox.sslcommerz.com");
  const url = new URL(baseUrl);

  if (
    env.isProduction &&
    (url.protocol !== "https:" ||
      !["securepay.sslcommerz.com", "sandbox.sslcommerz.com"].includes(
        url.hostname
      ))
  ) {
    throw new ApiError(
      503,
      "The payment gateway configuration is not allowed in production.",
      { code: "PAYMENT_CONFIGURATION_ERROR" }
    );
  }

  if (
    env.isProduction &&
    (url.username || url.password)
  ) {
    throw new ApiError(
      503,
      "The payment gateway configuration is not allowed in production.",
      { code: "PAYMENT_CONFIGURATION_ERROR" }
    );
  }

  return url.origin;
}

function serializeTransaction(
  doc: TransactionDocument & { _id: ObjectId },
  packageName: string | null = null
): PublicTransaction {
  return {
    id: doc._id.toHexString(),
    transactionId: doc.transactionId,
    bookingId: doc.bookingId.toHexString(),
    bookingNumber: doc.bookingNumber,
    packageName,
    customer: { id: doc.customerId, name: doc.customerName },
    manager: { id: doc.managerId, name: doc.managerName },
    amount: doc.amount,
    currency: doc.currency,
    paymentMethod: doc.paymentMethod,
    status: doc.status,
    failureReason: doc.failureReason ?? null,
    paidAt: doc.paidAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function verifyIpnSignature(payload: Record<string, unknown>): boolean {
  const verifyKeys =
    typeof payload.verify_key === "string"
      ? payload.verify_key.split(",").map((key) => key.trim())
      : [];
  const signature =
    typeof payload.verify_sign === "string" ? payload.verify_sign : "";
  const storePassword = env.payment.storePassword;
  const signedKeySet = new Set(verifyKeys);

  if (
    !env.payment.configured ||
    !storePassword ||
    verifyKeys.length === 0 ||
    !signedKeySet.has("tran_id") ||
    !signedKeySet.has("status") ||
    verifyKeys.some((key) => !/^[A-Za-z0-9_]+$/.test(key)) ||
    !/^[\da-f]{32}$/i.test(signature)
  ) {
    return false;
  }

  const signedFields = new Map<string, string>();
  for (const key of new Set(verifyKeys)) {
    const value = payload[key];
    if (
      typeof value !== "string" &&
      typeof value !== "number" &&
      typeof value !== "boolean"
    ) {
      return false;
    }
    signedFields.set(key, String(value));
  }

  signedFields.set(
    "store_passwd",
    createHash("md5").update(storePassword).digest("hex")
  );

  const signatureInput = [...signedFields.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => `${key[0]}=${value}`)
    .join("&");
  const expected = createHash("md5").update(signatureInput).digest();
  const received = Buffer.from(signature, "hex");

  return received.length === expected.length && timingSafeEqual(received, expected);
}

async function postForm(
  url: string,
  params: Record<string, string>
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) {
    throw new Error(`Payment gateway responded with status ${response.status}.`);
  }

  const payload: unknown = await response.json();
  if (!isRecord(payload)) {
    throw new Error("Payment gateway returned an unexpected response.");
  }

  return payload;
}

async function getJson(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) {
    throw new Error(
      `Payment validator responded with status ${response.status}.`
    );
  }

  const payload: unknown = await response.json();
  if (!isRecord(payload)) {
    throw new Error("Payment validator returned an unexpected response.");
  }

  return payload;
}

async function markBookingPaymentStatus(
  bookingId: ObjectId,
  paymentStatus: BookingDocument["paymentStatus"]
): Promise<void> {
  await bookings().updateOne(
    { _id: bookingId },
    { $set: { paymentStatus, updatedAt: new Date() } }
  );
}

async function failPendingTransaction(
  transaction: TransactionDocument & { _id: ObjectId },
  reason: string
): Promise<void> {
  const result = await transactions().updateOne(
    { _id: transaction._id, status: "Pending" },
    {
      $set: {
        status: "Failed",
        failureReason: reason,
        updatedAt: new Date(),
      },
    }
  );

  if (result.modifiedCount > 0) {
    const booking = await bookings().findOne({ _id: transaction.bookingId });
    if (booking && booking.paymentStatus === "Pending") {
      await markBookingPaymentStatus(transaction.bookingId, "Unpaid");
    }
  }
}

interface ValidationOutcome {
  valid: boolean;
  reason: string;
  payload: Record<string, unknown>;
}

async function validateWithGateway(
  transaction: TransactionDocument,
  valId: string
): Promise<ValidationOutcome> {
  if (!env.payment.configured) {
    return {
      valid: false,
      reason: "Payment gateway is not configured.",
      payload: {},
    };
  }

  const url = new URL(
    `${gatewayBaseUrl()}/validator/api/validationserverAPI.php`
  );
  url.searchParams.set("val_id", valId);
  url.searchParams.set("store_id", env.payment.storeId ?? "");
  url.searchParams.set("store_passwd", env.payment.storePassword ?? "");
  url.searchParams.set("format", "json");
  url.searchParams.set("v", "1");

  let payload: Record<string, unknown>;
  try {
    payload = await getJson(url.toString());
  } catch (error) {
    return {
      valid: false,
      reason: `Could not verify the payment with the gateway: ${(error as Error).message}`,
      payload: {},
    };
  }

  const status = String(payload.status ?? "").toUpperCase();
  const validStatus = status === "VALID" || status === "VALIDATED";
  const returnedAmount = Number(payload.amount);
  const returnedCurrency = String(payload.currency ?? "").toUpperCase();
  const returnedTransaction = String(payload.tran_id ?? "");
  const returnedValidationId = String(payload.val_id ?? "");

  if (!validStatus) {
    return {
      valid: false,
      reason: `Gateway validation returned status "${status || "unknown"}".`,
      payload,
    };
  }

  if (returnedTransaction !== transaction.transactionId) {
    return {
      valid: false,
      reason: "Gateway transaction id did not match the payment attempt.",
      payload,
    };
  }

  if (returnedValidationId !== valId) {
    return {
      valid: false,
      reason: "Gateway validation id did not match the payment attempt.",
      payload,
    };
  }

  if (
    !Number.isFinite(returnedAmount) ||
    Math.round(returnedAmount * 100) !== Math.round(transaction.amount * 100)
  ) {
    return {
      valid: false,
      reason: "The verified amount does not match the booking total.",
      payload,
    };
  }

  if (
    !returnedCurrency ||
    returnedCurrency !== transaction.currency.toUpperCase()
  ) {
    return {
      valid: false,
      reason: "The verified currency does not match the booking currency.",
      payload,
    };
  }

  return { valid: true, reason: "Payment verified.", payload };
}

interface MarkPaidResult {
  paid: boolean;
  duplicate: boolean;
}

function isTransactionUnsupported(error: unknown): boolean {
  const record = error as {
    code?: number;
    codeName?: string;
    message?: string;
    originalError?: unknown;
  };
  if (record.code === 20 || record.codeName === "IllegalOperation") return true;
  if (
    typeof record.message === "string" &&
    /transaction numbers|retryable writes|does not support transactions/i.test(
      record.message
    )
  ) {
    return true;
  }
  return record.originalError
    ? isTransactionUnsupported(record.originalError)
    : false;
}

async function markTransactionPaid(
  transaction: TransactionDocument & { _id: ObjectId },
  gatewayResponse: Record<string, unknown>
): Promise<MarkPaidResult> {
  if (transaction.status === "Paid") {
    await markBookingPaymentStatus(transaction.bookingId, "Paid");
    return { paid: true, duplicate: false };
  }
  if (transaction.status !== "Pending") {
    await failPendingTransaction(
      transaction,
      "An old or superseded gateway session cannot mark this payment paid."
    );
    return { paid: false, duplicate: false };
  }

  const existingPaid = await transactions().findOne({
    bookingId: transaction.bookingId,
    status: "Paid",
  });

  if (existingPaid) {
    if (existingPaid.transactionId === transaction.transactionId) {
      await markBookingPaymentStatus(transaction.bookingId, "Paid");
      return { paid: true, duplicate: false };
    }

    await failPendingTransaction(
      transaction,
      "Duplicate payment: this booking was already paid by another transaction and requires manual refund."
    );
    return { paid: false, duplicate: true };
  }

  const now = new Date();

  const paidUpdate = {
    $set: {
      status: "Paid" as const,
      paidAt: now,
      failureReason: null,
      gatewayValidationId:
        typeof gatewayResponse.val_id === "string"
          ? gatewayResponse.val_id
          : null,
      gatewayResponse,
      updatedAt: now,
    },
  };

  try {
    const session = getMongoClient().startSession();
    try {
      let updated = null;
      await session.withTransaction(async () => {
        updated = await transactions().findOneAndUpdate(
          { _id: transaction._id, status: "Pending" },
          paidUpdate,
          { returnDocument: "after", session }
        );
        if (!updated) return;
        await bookings().updateOne(
          { _id: transaction.bookingId },
          { $set: { paymentStatus: "Paid", updatedAt: now } },
          { session }
        );
      });

      if (!updated) {
        return { paid: false, duplicate: false };
      }
    } catch (error) {
      // Standalone MongoDB deployments do not support transactions. Use
      // conditional writes as an idempotent fallback, then reconcile the
      // booking state immediately and on every subsequent callback.
      if (!isTransactionUnsupported(error)) {
        if ((error as { code?: number }).code === 11000) {
          await failPendingTransaction(
            transaction,
            "Duplicate payment prevented by the database. A refund may be required."
          );
          return { paid: false, duplicate: true };
        }
        throw error;
      }

      const updated = await transactions().findOneAndUpdate(
        { _id: transaction._id, status: "Pending" },
        paidUpdate,
        { returnDocument: "after" }
      );
      if (!updated) return { paid: false, duplicate: false };
      await markBookingPaymentStatus(transaction.bookingId, "Paid");
    } finally {
      await session.endSession();
    }
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      await failPendingTransaction(
        transaction,
        "Duplicate payment prevented by the database. A refund may be required."
      );
      return { paid: false, duplicate: true };
    }
    throw error;
  }

  await notifyUser({
    userId: transaction.customerId,
    type: "payment_paid",
    title: "Payment successful",
    message: `Your payment of ${transaction.amount} ${transaction.currency} for booking ${transaction.bookingNumber} was verified successfully.`,
    bookingId: transaction.bookingId,
  });

  await notifyUser({
    userId: transaction.managerId,
    type: "payment_received",
    title: "Payment received",
    message: `${transaction.customerName} paid ${transaction.amount} ${transaction.currency} for booking ${transaction.bookingNumber}.`,
    bookingId: transaction.bookingId,
  });

  await sendPaymentCompletedEmail(transaction);

  return { paid: true, duplicate: false };
}

export async function initiatePayment(
  customer: AuthUser,
  bookingIdInput: string
): Promise<InitiatePaymentResult> {
  const bookingId = toObjectId(bookingIdInput, "booking id");
  const booking = await bookings().findOne({
    _id: bookingId,
    customerId: customer.id,
  });

  if (!booking) throw ApiError.notFound("Booking not found.");

  if (booking.status !== "Completed") {
    throw ApiError.badRequest(
      "Payment becomes available only after the event is marked Completed."
    );
  }

  if (booking.paymentStatus === "Paid") {
    throw ApiError.conflict("This booking has already been paid.");
  }

  const paidTransaction = await transactions().findOne({
    bookingId,
    status: "Paid",
  });
  if (paidTransaction) {
    throw ApiError.conflict("This booking has already been paid.");
  }

  if (!env.payment.configured) {
    throw ApiError.unavailable(
      "Online payments are not configured on this server yet."
    );
  }

  const account = await users().findOne({
    $or: [
      ...(ObjectId.isValid(customer.id) ? [{ _id: new ObjectId(customer.id) }] : []),
      { id: customer.id },
    ],
  });

  // Supersede stale pending attempts so the customer is never charged twice.
  await transactions().updateMany(
    { bookingId, status: "Pending" },
    {
      $set: {
        status: "Failed",
        failureReason: "Superseded by a newer payment attempt.",
        updatedAt: new Date(),
      },
    }
  );

  const now = new Date();
  const transactionId = generateTransactionId();
  const currency = env.payment.currency.toUpperCase();

  const transaction: TransactionDocument = {
    _id: new ObjectId(),
    transactionId,
    bookingId: booking._id,
    bookingNumber: booking.bookingNumber,
    customerId: booking.customerId,
    customerName: booking.customerName,
    managerId: booking.managerId,
    managerName: booking.managerName,
    amount: booking.totalAmount,
    currency,
    paymentMethod: "SSLCommerz",
    status: "Pending",
    gatewaySessionKey: null,
    gatewayUrl: null,
    gatewayValidationId: null,
    gatewayResponse: null,
    failureReason: null,
    paidAt: null,
    createdAt: now,
    updatedAt: now,
  };

  await transactions().insertOne(transaction);

  const params: Record<string, string> = {
    store_id: env.payment.storeId ?? "",
    store_passwd: env.payment.storePassword ?? "",
    total_amount: booking.totalAmount.toFixed(2),
    currency,
    tran_id: transactionId,
    success_url: `${env.apiPublicUrl}/api/payments/callback/success`,
    fail_url: `${env.apiPublicUrl}/api/payments/callback/fail`,
    cancel_url: `${env.apiPublicUrl}/api/payments/callback/cancel`,
    ipn_url: `${env.apiPublicUrl}/api/payments/ipn`,
    cus_name: booking.customerName,
    cus_email: booking.customerEmail,
    cus_add1: account?.address?.trim() || "Dhaka, Bangladesh",
    cus_city: "Dhaka",
    cus_country: "Bangladesh",
    cus_phone: account?.phone?.trim() || "01700000000",
    shipping_method: "NO",
    product_name: booking.packageSnapshot.name,
    product_category: booking.packageSnapshot.categoryName,
    product_profile: "general",
    num_of_item: String(booking.guestCount),
    value_a: booking._id.toHexString(),
    value_b: transactionId,
  };

  let gatewayResponse: Record<string, unknown>;
  try {
    gatewayResponse = await postForm(
      `${gatewayBaseUrl()}/gwprocess/v4/api.php`,
      params
    );
  } catch (error) {
    await failPendingTransaction(
      transaction,
      `Payment gateway request failed: ${(error as Error).message}`
    );
    throw new ApiError(
      502,
      "We could not reach the payment gateway. Please try again shortly.",
      { code: "PAYMENT_GATEWAY_ERROR", cause: error }
    );
  }

  const gatewayStatus = String(gatewayResponse.status ?? "").toUpperCase();
  let gatewayUrl: string | null = null;
  if (typeof gatewayResponse.GatewayPageURL === "string") {
    try {
      const candidate = new URL(gatewayResponse.GatewayPageURL);
      const configuredOrigin = new URL(gatewayBaseUrl()).origin;
      if (
        candidate.origin === configuredOrigin &&
        !candidate.username &&
        !candidate.password &&
        (!env.isProduction || candidate.protocol === "https:")
      ) {
        gatewayUrl = candidate.toString();
      }
    } catch {
      gatewayUrl = null;
    }
  }

  if (gatewayStatus !== "SUCCESS" || !gatewayUrl) {
    const reason =
      typeof gatewayResponse.failedreason === "string"
        ? gatewayResponse.failedreason
        : "The payment gateway rejected the payment request.";

    await failPendingTransaction(transaction, reason);

    throw new ApiError(502, reason, { code: "PAYMENT_GATEWAY_ERROR" });
  }

  await transactions().updateOne(
    { _id: transaction._id },
    {
      $set: {
        gatewaySessionKey:
          typeof gatewayResponse.sessionkey === "string"
            ? gatewayResponse.sessionkey
            : null,
        gatewayUrl,
        gatewayResponse,
        updatedAt: new Date(),
      },
    }
  );

  await markBookingPaymentStatus(booking._id, "Pending");

  return {
    transactionId,
    gatewayUrl,
    amount: booking.totalAmount,
    currency,
  };
}

export interface IpnResult {
  processed: boolean;
  paid: boolean;
  duplicate: boolean;
  reason: string;
}

/** Handles SSLCommerz IPN after signature and server-side validation. */
export async function handleIpn(
  payload: Record<string, unknown>
): Promise<IpnResult> {
  if (!verifyIpnSignature(payload)) {
    return {
      processed: false,
      paid: false,
      duplicate: false,
      reason: "Invalid IPN signature.",
    };
  }

  const transactionId =
    typeof payload.tran_id === "string" ? payload.tran_id : null;
  const valId = typeof payload.val_id === "string" ? payload.val_id : null;
  const gatewayStatus = String(payload.status ?? "").toUpperCase();

  if (!transactionId) {
    return {
      processed: false,
      paid: false,
      duplicate: false,
      reason: "Missing transaction id.",
    };
  }

  const transaction = await transactions().findOne({ transactionId });
  if (!transaction) {
    return {
      processed: false,
      paid: false,
      duplicate: false,
      reason: "Unknown transaction id.",
    };
  }

  if (transaction.status === "Paid") {
    return {
      processed: true,
      paid: true,
      duplicate: false,
      reason: "Transaction was already paid.",
    };
  }
  if (transaction.status !== "Pending") {
    return {
      processed: false,
      paid: false,
      duplicate: false,
      reason: "Transaction is no longer pending.",
    };
  }

  if (["FAILED", "INVALID", "EXPIRED", "CANCELLED"].includes(gatewayStatus)) {
    await failPendingTransaction(
      transaction,
      `Payment gateway reported status "${gatewayStatus}".`
    );
    return {
      processed: true,
      paid: false,
      duplicate: false,
      reason: `Gateway status ${gatewayStatus}.`,
    };
  }

  if (!valId) {
    await failPendingTransaction(
      transaction,
      "Payment notification did not include a validation id."
    );
    return {
      processed: true,
      paid: false,
      duplicate: false,
      reason: "Missing val_id.",
    };
  }

  const validation = await validateWithGateway(transaction, valId);

  if (!validation.valid) {
    await failPendingTransaction(transaction, validation.reason);
    return {
      processed: true,
      paid: false,
      duplicate: false,
      reason: validation.reason,
    };
  }

  const result = await markTransactionPaid(transaction, validation.payload);
  return {
    processed: true,
    paid: result.paid,
    duplicate: result.duplicate,
    reason: result.duplicate
      ? "Duplicate payment detected."
      : "Payment verified.",
  };
}

export type PaymentCallbackKind = "success" | "fail" | "cancel";

/** Handles the browser redirect from SSLCommerz and returns the target URL. */
export async function handlePaymentCallback(
  kind: PaymentCallbackKind,
  payload: Record<string, unknown>
): Promise<string> {
  const transactionId =
    typeof payload.tran_id === "string" ? payload.tran_id : null;
  const valId = typeof payload.val_id === "string" ? payload.val_id : null;

  const baseUrl =
    kind === "success"
      ? env.payment.successUrl
      : kind === "fail"
        ? env.payment.failUrl
        : env.payment.cancelUrl;

  const target = new URL(baseUrl);

  if (transactionId) target.searchParams.set("transactionId", transactionId);

  if (!transactionId) {
    target.searchParams.set("status", "failed");
    target.searchParams.set("reason", "Missing transaction id.");
    return target.toString();
  }

  const transaction = await transactions().findOne({ transactionId });
  if (!transaction) {
    target.searchParams.set("status", "failed");
    target.searchParams.set("reason", "Unknown transaction.");
    return target.toString();
  }

  if (transaction.status === "Paid") {
    await markBookingPaymentStatus(transaction.bookingId, "Paid");
    target.searchParams.set("status", "success");
    return target.toString();
  }

  if (transaction.status !== "Pending") {
    target.searchParams.set("status", "failed");
    target.searchParams.set(
      "reason",
      "This payment session is no longer pending."
    );
    return target.toString();
  }

  if (kind !== "success") {
    await failPendingTransaction(
      transaction,
      kind === "cancel"
        ? "Customer cancelled the payment."
        : "Payment failed at the gateway."
    );
    target.searchParams.set("status", kind === "cancel" ? "cancelled" : "failed");
    return target.toString();
  }

  if (!valId) {
    target.searchParams.set("status", "failed");
    target.searchParams.set("reason", "Payment could not be verified.");
    return target.toString();
  }

  const validation = await validateWithGateway(transaction, valId);
  if (!validation.valid) {
    await failPendingTransaction(transaction, validation.reason);
    target.searchParams.set("status", "failed");
    target.searchParams.set("reason", validation.reason);
    return target.toString();
  }

  const result = await markTransactionPaid(transaction, validation.payload);
  target.searchParams.set("status", result.paid ? "success" : "failed");

  if (result.duplicate) {
    target.searchParams.set(
      "reason",
      "This booking was already paid. Please contact support if you were charged twice."
    );
  }

  return target.toString();
}

export async function requestPaymentRefund(
  admin: AuthUser,
  id: string,
  input: { gatewayRefundReference?: string; reason: string }
): Promise<{
  id: string;
  transactionId: string;
  refundStatus: "requested";
  gatewayRefundReference: string | null;
  status: "Paid";
}> {
  if (admin.role !== "admin") {
    throw ApiError.forbidden("Only administrators can request payment refunds.");
  }

  const transaction = await transactions().findOne({
    _id: toObjectId(id, "transaction id"),
  });
  if (!transaction) throw ApiError.notFound("Transaction not found.");
  if (transaction.status !== "Paid") {
    throw ApiError.badRequest(
      "Only successfully paid transactions can enter the refund workflow."
    );
  }

  if (transaction.refundStatus === "verified") {
    throw ApiError.conflict(
      "This payment has already been verified as refunded."
    );
  }

  const now = new Date();
  const updated = await transactions().findOneAndUpdate(
    {
      _id: transaction._id,
      status: "Paid",
      refundStatus: { $ne: "verified" },
    },
    {
      $set: {
        refundStatus: "requested",
        refundReference: input.gatewayRefundReference ?? null,
        refundRequestedAt: transaction.refundRequestedAt ?? now,
        updatedAt: now,
      },
    },
    { returnDocument: "after" }
  );
  if (!updated) {
    throw ApiError.conflict("The refund workflow has already been processed.");
  }

  await recordAudit({
    actorId: admin.id,
    action: "payment.refund_requested",
    targetId: transaction._id.toHexString(),
    details: {
      transactionId: transaction.transactionId,
      bookingId: transaction.bookingId.toHexString(),
      reason: input.reason,
      gatewayRefundReference: input.gatewayRefundReference ?? null,
    },
  });

  return {
    id: transaction._id.toHexString(),
    transactionId: transaction.transactionId,
    refundStatus: "requested",
    gatewayRefundReference: input.gatewayRefundReference ?? null,
    status: "Paid",
  };
}

export async function listPayments(
  user: AuthUser,
  query: ListPaymentsQuery
): Promise<{
  data: PublicTransaction[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const { page, limit, skip } = getPagination(query.page, query.limit);
  const filter: Filter<TransactionDocument> = {};

  if (user.role === "customer") filter.customerId = user.id;
  if (user.role === "manager") filter.managerId = user.id;

  if (user.role === "admin" && query.managerId) {
    filter.managerId = query.managerId;
  }

  if (query.status) filter.status = query.status;
  if (query.paymentMethod) filter.paymentMethod = query.paymentMethod;
  if (query.bookingId) {
    filter.bookingId = toObjectId(query.bookingId, "booking id");
  }
  if (query.dateFrom || query.dateTo) {
    const createdAt: { $gte?: Date; $lte?: Date } = {};
    if (query.dateFrom) createdAt.$gte = query.dateFrom;
    if (query.dateTo) createdAt.$lte = query.dateTo;
    filter.createdAt = createdAt;
  }

  if (query.search) {
    const regex = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [
      { transactionId: regex },
      { bookingNumber: regex },
      { customerName: regex },
    ];
  }

  const sortMap: Record<
    ListPaymentsQuery["sort"],
    Record<string, 1 | -1>
  > = {
    newest: { createdAt: -1, _id: -1 },
    oldest: { createdAt: 1, _id: 1 },
    "amount-desc": { amount: -1, _id: 1 },
    "amount-asc": { amount: 1, _id: 1 },
  };

  const [total, docs] = await Promise.all([
    transactions().countDocuments(filter),
    transactions()
      .find(filter)
      .sort(sortMap[query.sort])
      .skip(skip)
      .limit(limit)
      .toArray(),
  ]);

  const packageNames = await loadPackageNames(docs);

  return {
    data: docs.map((doc) =>
      serializeTransaction(
        doc,
        packageNames.get(doc.bookingId.toHexString()) ?? null
      )
    ),
    pagination: buildPagination(page, limit, total),
  };
}

export async function getPaymentDetail(
  id: string,
  user: AuthUser
): Promise<PublicTransaction> {
  const doc = await transactions().findOne({
    _id: toObjectId(id, "transaction id"),
  });

  if (!doc) throw ApiError.notFound("Transaction not found.");

  if (
    user.role !== "admin" &&
    doc.customerId !== user.id &&
    doc.managerId !== user.id
  ) {
    throw ApiError.forbidden("You do not have access to this transaction.");
  }

  const packageNames = await loadPackageNames([doc]);
  return serializeTransaction(
    doc,
    packageNames.get(doc.bookingId.toHexString()) ?? null
  );
}

/** Admin-only transaction detail with an allowlisted gateway verification view. */
export async function getAdminPaymentDetail(
  id: string,
  user: AuthUser
): Promise<AdminPaymentDetail> {
  if (user.role !== "admin") {
    throw ApiError.forbidden("Only administrators can view admin transaction details.");
  }

  const doc = await transactions().findOne({
    _id: toObjectId(id, "transaction id"),
  });
  if (!doc) throw ApiError.notFound("Transaction not found.");

  const booking = await bookings().findOne({ _id: doc.bookingId });
  const packageSnapshot = booking?.packageSnapshot ?? null;
  const gatewayResponse = isRecord(doc.gatewayResponse)
    ? doc.gatewayResponse
    : {};
  const isVerified =
    (doc.status === "Paid" || doc.status === "Refunded") &&
    typeof doc.gatewayValidationId === "string" &&
    doc.gatewayValidationId.length > 0;
  const packageName = packageSnapshot?.name ?? null;

  return {
    ...serializeTransaction(doc, packageName),
    customer: {
      id: doc.customerId,
      name: doc.customerName,
      email: booking?.customerEmail ?? null,
    },
    booking: booking
      ? {
          id: booking._id.toHexString(),
          eventType: booking.eventType,
          eventDate: booking.eventDate,
          location: booking.location,
          guestCount: booking.guestCount,
          totalAmount: booking.totalAmount,
          status: booking.status,
          paymentStatus: booking.paymentStatus,
        }
      : null,
    package: packageSnapshot
      ? {
          packageId: packageSnapshot.packageId,
          name: packageSnapshot.name,
          description: packageSnapshot.description,
          image: packageSnapshot.image,
          categoryName: packageSnapshot.categoryName,
          categorySlug: packageSnapshot.categorySlug,
          pricePerPerson: packageSnapshot.pricePerPerson,
          minimumGuests: packageSnapshot.minimumGuests,
        }
      : null,
    gatewayVerification: {
      result: isVerified
        ? "Verified"
        : doc.status === "Pending"
          ? "Pending"
          : "Not verified",
      validationId: isVerified ? doc.gatewayValidationId ?? null : null,
      transactionReference:
        isVerified && typeof gatewayResponse.bank_tran_id === "string"
          ? gatewayResponse.bank_tran_id
          : null,
      status:
        isVerified && typeof gatewayResponse.status === "string"
          ? gatewayResponse.status
          : null,
      verifiedAt: isVerified ? doc.paidAt ?? null : null,
    },
  };
}

/**
 * Resolves the booked package name for each transaction's booking without
 * changing the stored transaction shape. Missing bookings simply yield `null`.
 */
async function loadPackageNames(
  docs: readonly (TransactionDocument & { _id: ObjectId })[]
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (docs.length === 0) return result;

  const uniqueIds = [
    ...new Set(docs.map((doc) => doc.bookingId.toHexString())),
  ];
  const objectIds = uniqueIds
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));
  if (objectIds.length === 0) return result;

  const bookingDocs = await bookings()
    .find(
      { _id: { $in: objectIds } },
      { projection: { packageSnapshot: 1 } }
    )
    .toArray();

  for (const booking of bookingDocs) {
    const name = booking.packageSnapshot?.name?.trim();
    if (name) result.set(booking._id.toHexString(), name);
  }

  return result;
}
