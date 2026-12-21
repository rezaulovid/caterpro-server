import { randomBytes } from "node:crypto";
import { ObjectId } from "mongodb";
import { ApiError } from "./http.js";

/** Converts a route/body id to an ObjectId or throws a 400. */
export function toObjectId(value: string, field = "id"): ObjectId {
  if (!ObjectId.isValid(value)) {
    throw ApiError.badRequest(`Invalid ${field}.`);
  }

  return new ObjectId(value);
}

export function idString(value: ObjectId | string): string {
  return typeof value === "string" ? value : value.toHexString();
}

/** Builds a human-readable, unique-enough public booking number. */
export function generateBookingNumber(): string {
  const time = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `CP-${time}-${random}`;
}

/** Builds a unique transaction id for a single payment attempt. */
export function generateTransactionId(): string {
  const random = BigInt(`0x${randomBytes(16).toString("hex")}`)
    .toString(36)
    .toUpperCase();
  return `TXN-${random}`;
}

/** Creates a stable id for an embedded menu item. */
export function generateMenuItemId(): string {
  return new ObjectId().toHexString();
}
