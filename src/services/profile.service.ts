import { ObjectId, type Filter } from "mongodb";
import { managerProfiles, users } from "../db/collections.js";
import { ApiError } from "../lib/http.js";
import type {
  AuthUser,
  ManagerProfileDocument,
  Role,
  UserDocument,
} from "../types/models.js";
import type { updateProfileSchema } from "../validators/profile.js";
import type { z } from "zod";

type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export function normalizeRole(value: unknown): Role {
  if (value === "admin" || value === "manager") return value;
  return "customer";
}

export function userLookupFilter(userId: string): Filter<UserDocument> {
  return ObjectId.isValid(userId)
    ? {
        $or: [
          { _id: new ObjectId(userId) },
          ...(userId ? [{ id: userId }] : []),
        ],
      }
    : { id: userId };
}

export interface PublicProfile {
  id: string;
  name: string;
  email: string;
  role: Role;
  image: string | null;
  phone: string | null;
  address: string | null;
  isActive: boolean;
  managerProfile: {
    businessName: string;
    description: string;
    contactNumber: string | null;
    address: string | null;
    image: string | null;
  } | null;
}

function serializeProfile(
  user: UserDocument & { _id: ObjectId },
  profile: ManagerProfileDocument | null
): PublicProfile {
  return {
    id: user._id.toHexString(),
    name: user.name,
    email: user.email,
    role: normalizeRole(user.role),
    image: user.image ?? null,
    phone: user.phone ?? null,
    address: user.address ?? null,
    isActive: user.isActive !== false,
    managerProfile: profile
      ? {
          businessName: profile.businessName,
          description: profile.description,
          contactNumber: profile.contactNumber ?? null,
          address: profile.address ?? null,
          image: profile.image ?? null,
        }
      : null,
  };
}

async function loadProfile(userId: string): Promise<PublicProfile> {
  const user = await users().findOne(userLookupFilter(userId));
  if (!user) throw ApiError.notFound("Account not found.");

  const profile = await managerProfiles().findOne({ userId: user._id.toHexString() });
  return serializeProfile(user, profile);
}

export async function getProfile(user: AuthUser): Promise<PublicProfile> {
  return loadProfile(user.id);
}

export async function updateProfile(
  user: AuthUser,
  input: UpdateProfileInput
): Promise<PublicProfile> {
  const userFilter = userLookupFilter(user.id);
  const existing = await users().findOne(userFilter);
  if (!existing) throw ApiError.notFound("Account not found.");

  const userSet: Partial<UserDocument> = { updatedAt: new Date() };

  if (input.name !== undefined) userSet.name = input.name;
  if (input.image !== undefined) userSet.image = input.image || null;
  if (input.phone !== undefined) userSet.phone = input.phone || null;
  if (input.address !== undefined) userSet.address = input.address || null;

  const hasUserChanges = Object.keys(userSet).length > 1;

  if (hasUserChanges) {
    await users().updateOne({ _id: existing._id }, { $set: userSet });
  }

  // Business profile fields apply only to catering managers.
  if (normalizeRole(existing.role) === "manager") {
    const businessSet: Partial<ManagerProfileDocument> = {
      updatedAt: new Date(),
    };

    if (input.businessName !== undefined) businessSet.businessName = input.businessName;
    if (input.businessDescription !== undefined) {
      businessSet.description = input.businessDescription;
    }
    if (input.contactNumber !== undefined) {
      businessSet.contactNumber = input.contactNumber || null;
    }
    if (input.businessAddress !== undefined) {
      businessSet.address = input.businessAddress || null;
    }
    if (input.businessImage !== undefined) {
      businessSet.image = input.businessImage || null;
    }

    const hasBusinessChanges = Object.keys(businessSet).length > 1;

    if (hasBusinessChanges) {
      const now = new Date();
      await managerProfiles().updateOne(
        { userId: existing._id.toHexString() },
        {
          $set: businessSet,
          $setOnInsert: {
            userId: existing._id.toHexString(),
            businessName: existing.name,
            description: "",
            createdAt: now,
          },
        },
        { upsert: true }
      );
    }
  }

  return loadProfile(user.id);
}
