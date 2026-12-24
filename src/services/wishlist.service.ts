import { ObjectId } from "mongodb";

import { packages, wishlists } from "../db/collections.js";
import { ApiError } from "../lib/http.js";
import { toObjectId } from "../lib/ids.js";
import { getPublicPackagesByIds, type PublicPackage } from "./package.service.js";

export interface PublicWishlistItem {
  packageId: string;
  savedAt: Date;
  available: boolean;
  package: PublicPackage | null;
}

/** Restricts customers to their own wishlist; other roles have no wishlist. */
function assertCustomer(role: string): void {
  if (role !== "customer") {
    throw ApiError.forbidden("Only customers can manage a wishlist.");
  }
}

/** Lists the authenticated customer's saved packages, flagging unavailable ones. */
export async function listWishlist(user: {
  id: string;
  role: string;
}): Promise<{ data: PublicWishlistItem[]; packageIds: string[] }> {
  assertCustomer(user.role);

  const docs = await wishlists()
    .find({ userId: user.id })
    .sort({ createdAt: -1 })
    .toArray();

  const available = await getPublicPackagesByIds(
    docs.map((doc) => doc.packageId)
  );

  const data: PublicWishlistItem[] = docs.map((doc) => {
    const packageId = doc.packageId.toHexString();
    const pkg = available.get(packageId) ?? null;
    return {
      packageId,
      savedAt: doc.createdAt,
      available: pkg !== null,
      package: pkg,
    };
  });

  return {
    data,
    packageIds: data.filter((item) => item.available).map((item) => item.packageId),
  };
}

/** Adds a package to the customer's wishlist. Idempotent and unique. */
export async function addToWishlist(
  user: { id: string; role: string },
  packageIdInput: string
): Promise<{ packageId: string; saved: boolean }> {
  assertCustomer(user.role);
  const packageId = toObjectId(packageIdInput, "package id");

  const pkg = await packages().findOne({
    _id: packageId,
    isVisible: true,
    status: "published",
  });
  if (!pkg) {
    throw ApiError.notFound("This package is not available to save.");
  }

  try {
    await wishlists().updateOne(
      { userId: user.id, packageId },
      {
        $setOnInsert: {
          _id: new ObjectId(),
          userId: user.id,
          packageId,
          createdAt: new Date(),
        },
      },
      { upsert: true }
    );
  } catch (error) {
    // Concurrent inserts hitting the unique index are equivalent to success.
    if ((error as { code?: number }).code !== 11000) throw error;
  }

  return { packageId: packageId.toHexString(), saved: true };
}

/** Removes a saved package (or a stale entry for a deleted package). */
export async function removeFromWishlist(
  user: { id: string; role: string },
  packageIdInput: string
): Promise<{ packageId: string; removed: boolean }> {
  assertCustomer(user.role);
  const packageId = toObjectId(packageIdInput, "package id");

  const result = await wishlists().deleteOne({ userId: user.id, packageId });
  return {
    packageId: packageId.toHexString(),
    removed: result.deletedCount > 0,
  };
}
