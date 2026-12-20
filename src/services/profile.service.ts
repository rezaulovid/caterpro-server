import { ObjectId, type Filter } from "mongodb";
import { auditLogs, managerProfiles, users } from "../db/collections.js";
import { getDb } from "../db/mongo.js";
import { recordAudit } from "../lib/audit.js";
import { ApiError } from "../lib/http.js";
import { normalizeRole } from "../lib/roles.js";
import type {
  AuthUser,
  ManagerProfileDocument,
  Role,
  UserDocument,
} from "../types/models.js";
import type { updateProfileSchema } from "../validators/profile.js";
import type { z } from "zod";

type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export { normalizeRole };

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

export interface ProfileActivityEntry {
  id: string;
  action: string;
  /** Profile fields changed by this update (e.g. `name`, `image`). */
  fields: string[];
  createdAt: Date | null;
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
  createdAt: Date | null;
  updatedAt: Date | null;
  lastLoginAt: Date | null;
  recentActivity: ProfileActivityEntry[];
  managerProfile: {
    businessName: string;
    description: string;
    contactNumber: string | null;
    address: string | null;
    image: string | null;
  } | null;
}

const RECENT_ACTIVITY_LIMIT = 5;

function serializeProfile(
  user: UserDocument & { _id: ObjectId },
  profile: ManagerProfileDocument | null,
  activity: { lastLoginAt: Date | null; recentActivity: ProfileActivityEntry[] }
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
    createdAt: user.createdAt ?? null,
    updatedAt: user.updatedAt ?? null,
    lastLoginAt: activity.lastLoginAt,
    recentActivity: activity.recentActivity,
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

/** Own-account audit entries recorded when the profile is updated. */
async function loadRecentActivity(
  userId: string
): Promise<ProfileActivityEntry[]> {
  try {
    const docs = await auditLogs()
      .find({ actorId: userId, targetId: userId, action: "profile.updated" })
      .sort({ createdAt: -1 })
      .limit(RECENT_ACTIVITY_LIMIT)
      .toArray();

    return docs.map((doc) => {
      const rawFields = doc.details?.fields;
      return {
        id: doc._id.toHexString(),
        action: doc.action,
        fields: Array.isArray(rawFields)
          ? rawFields.filter(
              (field): field is string => typeof field === "string"
            )
          : [],
        createdAt: doc.createdAt ?? null,
      };
    });
  } catch (error) {
    // Activity is supplementary; never fail a profile read because of it.
    console.error("[profile] Unable to load recent activity:", error);
    return [];
  }
}

interface SessionTimestamp {
  userId?: string | ObjectId;
  createdAt?: Date;
}

/**
 * Reads the newest BetterAuth session document for the user (the session
 * collection lives in the same MongoDB database). Best-effort: a missing
 * collection or read error simply hides the "last sign-in" entry.
 */
async function loadLastLoginAt(userId: string): Promise<Date | null> {
  try {
    const owners: (string | ObjectId)[] = [userId];
    if (ObjectId.isValid(userId)) owners.push(new ObjectId(userId));

    const session = await getDb()
      .collection<SessionTimestamp>("session")
      .findOne(
        { userId: { $in: owners } },
        { sort: { createdAt: -1 }, projection: { createdAt: 1 } }
      );

    return session?.createdAt ?? null;
  } catch (error) {
    console.error("[profile] Unable to load last sign-in:", error);
    return null;
  }
}

async function loadProfile(userId: string): Promise<PublicProfile> {
  const user = await users().findOne(userLookupFilter(userId));
  if (!user) throw ApiError.notFound("Account not found.");

  const canonicalId = user._id.toHexString();
  const [profile, lastLoginAt, recentActivity] = await Promise.all([
    managerProfiles().findOne({ userId: canonicalId }),
    loadLastLoginAt(canonicalId),
    loadRecentActivity(canonicalId),
  ]);

  return serializeProfile(user, profile, { lastLoginAt, recentActivity });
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

  const userId = existing._id.toHexString();
  const now = new Date();

  const userSet: Partial<UserDocument> = {};
  const changedFields: string[] = [];

  if (input.name !== undefined && input.name !== existing.name) {
    userSet.name = input.name;
    changedFields.push("name");
  }

  if (input.image !== undefined) {
    const nextImage = input.image || null;
    if (nextImage !== (existing.image ?? null)) {
      userSet.image = nextImage;
      changedFields.push("image");
    }
  }

  if (input.phone !== undefined) {
    const nextPhone = input.phone || null;
    if (nextPhone !== (existing.phone ?? null)) {
      userSet.phone = nextPhone;
      changedFields.push("phone");
    }
  }

  if (input.address !== undefined) {
    const nextAddress = input.address || null;
    if (nextAddress !== (existing.address ?? null)) {
      userSet.address = nextAddress;
      changedFields.push("address");
    }
  }

  if (changedFields.length > 0) {
    await users().updateOne(
      { _id: existing._id },
      { $set: { ...userSet, updatedAt: now } }
    );
  }

  // Business profile fields apply only to catering managers.
  if (normalizeRole(existing.role) === "manager") {
    const currentProfile = await managerProfiles().findOne({ userId });
    const businessSet: Partial<ManagerProfileDocument> = {};

    if (
      input.businessName !== undefined &&
      input.businessName !== currentProfile?.businessName
    ) {
      businessSet.businessName = input.businessName;
      changedFields.push("businessName");
    }

    if (
      input.businessDescription !== undefined &&
      input.businessDescription !== currentProfile?.description
    ) {
      businessSet.description = input.businessDescription;
      changedFields.push("businessDescription");
    }

    if (input.contactNumber !== undefined) {
      const nextContact = input.contactNumber || null;
      if (nextContact !== (currentProfile?.contactNumber ?? null)) {
        businessSet.contactNumber = nextContact;
        changedFields.push("contactNumber");
      }
    }

    if (input.businessAddress !== undefined) {
      const nextAddress = input.businessAddress || null;
      if (nextAddress !== (currentProfile?.address ?? null)) {
        businessSet.address = nextAddress;
        changedFields.push("businessAddress");
      }
    }

    if (input.businessImage !== undefined) {
      const nextImage = input.businessImage || null;
      if (nextImage !== (currentProfile?.image ?? null)) {
        businessSet.image = nextImage;
        changedFields.push("businessImage");
      }
    }

    const hasBusinessChanges = Object.keys(businessSet).length > 0;

    if (hasBusinessChanges) {
      const setOnInsert: Partial<ManagerProfileDocument> = {
        userId,
        createdAt: now,
      };

      // Never repeat a field in both $set and $setOnInsert; only default
      // fields that the request did not already set.
      if (businessSet.businessName === undefined) {
        setOnInsert.businessName =
          currentProfile?.businessName ?? existing.name;
      }
      if (businessSet.description === undefined) {
        setOnInsert.description = currentProfile?.description ?? "";
      }

      await managerProfiles().updateOne(
        { userId },
        {
          $set: { ...businessSet, updatedAt: now },
          $setOnInsert: setOnInsert,
        },
        { upsert: true }
      );
    }
  }

  if (changedFields.length > 0) {
    await recordAudit({
      actorId: user.id,
      action: "profile.updated",
      targetId: userId,
      details: { fields: changedFields },
    });
  }

  return loadProfile(user.id);
}
