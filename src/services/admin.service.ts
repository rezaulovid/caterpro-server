import { ObjectId, type Filter } from "mongodb";
import {
  bookings,
  managerProfiles,
  packages,
  transactions,
  users,
} from "../db/collections.js";
import { ApiError } from "../lib/http.js";
import { recordAudit } from "../lib/audit.js";
import { notifyUser } from "../lib/notifications.js";
import { buildPagination, getPagination } from "../lib/pagination.js";
import { escapeRegex } from "../lib/text.js";
import type {
  AuthUser,
  ManagerApprovalStatus,
  ManagerProfileDocument,
  Role,
  UserDocument,
} from "../types/models.js";
import {
  ROLE_STORAGE_VALUE,
  ROLE_STORAGE_VALUES,
} from "../lib/roles.js";
import { listBookings, type PublicBooking } from "./booking.service.js";
import { normalizeRole, userLookupFilter } from "./profile.service.js";
import {
  listManagerPackages,
  type PublicPackage,
} from "./package.service.js";

export interface AdminUser {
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
}

export interface ManagerStats {
  totalPackages: number;
  totalBookings: number;
  completedEvents: number;
  awaitingPayment: number;
  revenue: number;
}

export interface AdminManager extends AdminUser {
  /** Legacy manager accounts without a stored value are treated as approved. */
  approvalStatus: ManagerApprovalStatus;
  managerProfile: {
    businessName: string;
    description: string;
    contactNumber: string | null;
    address: string | null;
    image: string | null;
  } | null;
  stats: ManagerStats;
}

function serializeAdminUser(
  doc: UserDocument & { _id: ObjectId }
): AdminUser {
  return {
    id: doc._id.toHexString(),
    name: doc.name,
    email: doc.email,
    role: normalizeRole(doc.role),
    image: doc.image ?? null,
    phone: doc.phone ?? null,
    address: doc.address ?? null,
    isActive: doc.isActive !== false,
    createdAt: doc.createdAt ?? null,
    updatedAt: doc.updatedAt ?? null,
  };
}

/** Normalises stored approval values; missing/unknown values mean approved. */
export function normalizeManagerApproval(value: unknown): ManagerApprovalStatus {
  return value === "pending" || value === "rejected" ? value : "approved";
}

function approvalFilter(status: ManagerApprovalStatus): Filter<UserDocument> {
  if (status === "approved") {
    return {
      $or: [
        { managerApprovalStatus: "approved" },
        { managerApprovalStatus: { $exists: false } },
        { managerApprovalStatus: null },
      ],
    };
  }

  return { managerApprovalStatus: status };
}

function serializeManagerProfile(profile: ManagerProfileDocument | null) {
  if (!profile) return null;
  return {
    businessName: profile.businessName,
    description: profile.description,
    contactNumber: profile.contactNumber ?? null,
    address: profile.address ?? null,
    image: profile.image ?? null,
  };
}

function buildUserFilter(query: {
  search?: string;
  role?: Role;
  isActive?: boolean;
  base?: Filter<UserDocument>;
}): Filter<UserDocument> {
  const conditions: Filter<UserDocument>[] = [];

  if (query.base) conditions.push(query.base);

  if (query.search) {
    const regex = new RegExp(escapeRegex(query.search), "i");
    conditions.push({ $or: [{ name: regex }, { email: regex }] });
  }

  if (query.role === "customer") {
    conditions.push({
      $or: [
        { role: { $in: [...ROLE_STORAGE_VALUES.customer] } },
        { role: { $exists: false } },
      ],
    });
  } else if (query.role) {
    conditions.push({ role: { $in: [...ROLE_STORAGE_VALUES[query.role]] } });
  }

  if (query.isActive === true) {
    conditions.push({ isActive: { $ne: false } });
  } else if (query.isActive === false) {
    conditions.push({ isActive: false });
  }

  return conditions.length > 0 ? { $and: conditions } : {};
}

export async function listUsers(query: {
  page: number;
  limit: number;
  search?: string;
  role?: Role;
  isActive?: boolean;
}): Promise<{
  data: AdminUser[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const { page, limit, skip } = getPagination(query.page, query.limit);
  const filter = buildUserFilter(query);

  const [total, docs] = await Promise.all([
    users().countDocuments(filter),
    users()
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
  ]);

  return {
    data: docs.map(serializeAdminUser),
    pagination: buildPagination(page, limit, total),
  };
}

export async function getUser(id: string): Promise<AdminUser> {
  const doc = await users().findOne(userLookupFilter(id));
  if (!doc) throw ApiError.notFound("User not found.");
  return serializeAdminUser(doc);
}

async function ensureManagerProfile(
  user: UserDocument & { _id: ObjectId }
): Promise<void> {
  const userId = user._id.toHexString();
  const now = new Date();

  await managerProfiles().updateOne(
    { userId },
    {
      $setOnInsert: {
        userId,
        businessName: user.name,
        description: "",
        contactNumber: user.phone ?? null,
        address: user.address ?? null,
        image: user.image ?? null,
        createdAt: now,
        updatedAt: now,
      },
    },
    { upsert: true }
  );
}

/** Refuses to remove the final active administrator from the platform. */
async function assertNotLastActiveAdmin(
  target: UserDocument & { _id: ObjectId }
): Promise<void> {
  if (normalizeRole(target.role) !== "admin") return;

  const remainingAdmins = await users().countDocuments({
    _id: { $ne: target._id },
    role: { $in: [...ROLE_STORAGE_VALUES.admin] },
    isActive: { $ne: false },
    banned: { $ne: true },
  });

  if (remainingAdmins === 0) {
    throw ApiError.badRequest(
      "CaterPro needs at least one active administrator. Add another admin before removing this account's access."
    );
  }
}

export async function changeUserRole(
  admin: AuthUser,
  targetId: string,
  role: Role
): Promise<AdminUser> {
  const target = await users().findOne(userLookupFilter(targetId));
  if (!target) throw ApiError.notFound("User not found.");

  const targetUserId = target._id.toHexString();
  const previousRole = normalizeRole(target.role);

  if (targetUserId === admin.id) {
    throw ApiError.badRequest("You cannot change your own role.");
  }

  if (previousRole === role) {
    return serializeAdminUser(target);
  }

  if (previousRole === "admin" && role !== "admin") {
    await assertNotLastActiveAdmin(target);
  }

  const now = new Date();
  const set: Partial<UserDocument> = {
    role: ROLE_STORAGE_VALUE[role],
    updatedAt: now,
  };

  // Promotions into a manager account begin as pending admin approval.
  if (role === "manager" && previousRole !== "manager") {
    set.managerApprovalStatus = "pending";
    set.managerApprovedAt = null;
  }

  await users().updateOne({ _id: target._id }, { $set: set });

  if (role === "manager") {
    await ensureManagerProfile(target);
  }

  await recordAudit({
    actorId: admin.id,
    action: "user.role_changed",
    targetId: targetUserId,
    details: { from: previousRole, to: role },
  });

  await notifyUser({
    userId: targetUserId,
    type: "account_role",
    title: "Your account role was updated",
    message:
      role === "manager"
        ? "You are now a Catering Manager on CaterPro. Complete your business profile and start publishing packages while an administrator reviews your account."
        : role === "admin"
          ? "You have been granted Admin access on CaterPro."
          : "Your account role was changed to Customer.",
  });

  return serializeAdminUser({ ...target, role });
}

export async function setUserActive(
  admin: AuthUser,
  targetId: string,
  isActive: boolean
): Promise<AdminUser> {
  const target = await users().findOne(userLookupFilter(targetId));
  if (!target) throw ApiError.notFound("User not found.");

  const targetUserId = target._id.toHexString();

  if (targetUserId === admin.id) {
    throw ApiError.badRequest("You cannot deactivate your own account.");
  }

  if (!isActive && normalizeRole(target.role) === "admin") {
    await assertNotLastActiveAdmin(target);
  }

  await users().updateOne(
    { _id: target._id },
    { $set: { isActive, updatedAt: new Date() } }
  );

  await recordAudit({
    actorId: admin.id,
    action: isActive ? "user.activated" : "user.deactivated",
    targetId: targetUserId,
  });

  return serializeAdminUser({ ...target, isActive });
}

export async function setManagerApproval(
  admin: AuthUser,
  targetId: string,
  status: ManagerApprovalStatus
): Promise<AdminManager> {
  const target = await users().findOne(userLookupFilter(targetId));
  if (!target || normalizeRole(target.role) !== "manager") {
    throw ApiError.notFound("Catering manager not found.");
  }

  const targetUserId = target._id.toHexString();
  const now = new Date();

  await users().updateOne(
    { _id: target._id },
    {
      $set: {
        managerApprovalStatus: status,
        managerApprovedAt: status === "approved" ? now : null,
        updatedAt: now,
      },
    }
  );

  await recordAudit({
    actorId: admin.id,
    action: `manager.${status}`,
    targetId: targetUserId,
  });

  await notifyUser({
    userId: targetUserId,
    type: "account_approval",
    title:
      status === "approved"
        ? "Your catering manager account is approved"
        : status === "rejected"
          ? "Your catering manager application was not approved"
          : "Your catering manager account is awaiting approval",
    message:
      status === "approved"
        ? "An administrator approved your Catering Manager account. Your published packages can now reach customers."
        : status === "rejected"
          ? "An administrator did not approve your Catering Manager account. Contact support if you believe this was a mistake."
          : "An administrator moved your Catering Manager account back to pending review.",
  });

  const [profile, statsMap] = await Promise.all([
    managerProfiles().findOne({ userId: targetUserId }),
    loadManagerStats([targetUserId]),
  ]);

  return {
    ...serializeAdminUser(target),
    approvalStatus: status,
    managerProfile: serializeManagerProfile(profile),
    stats: statsMap.get(targetUserId) ?? {
      totalPackages: 0,
      totalBookings: 0,
      completedEvents: 0,
      awaitingPayment: 0,
      revenue: 0,
    },
  };
}

async function loadManagerStats(
  managerIds: readonly string[]
): Promise<Map<string, ManagerStats>> {
  const map = new Map<string, ManagerStats>();
  if (managerIds.length === 0) return map;

  for (const id of managerIds) {
    map.set(id, {
      totalPackages: 0,
      totalBookings: 0,
      completedEvents: 0,
      awaitingPayment: 0,
      revenue: 0,
    });
  }

  const ids = [...managerIds];

  const [packageRows, bookingRows, revenueRows] = await Promise.all([
    packages()
      .aggregate<{ _id: string; count: number }>([
        { $match: { managerId: { $in: ids }, status: { $ne: "archived" } } },
        { $group: { _id: "$managerId", count: { $sum: 1 } } },
      ])
      .toArray(),
    bookings()
      .aggregate<{
        _id: string;
        totalBookings: number;
        completedEvents: number;
        awaitingPayment: number;
      }>([
        { $match: { managerId: { $in: ids } } },
        {
          $group: {
            _id: "$managerId",
            totalBookings: { $sum: 1 },
            completedEvents: {
              $sum: { $cond: [{ $eq: ["$status", "Completed"] }, 1, 0] },
            },
            awaitingPayment: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $eq: ["$status", "Completed"] },
                      { $ne: ["$paymentStatus", "Paid"] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ])
      .toArray(),
    transactions()
      .aggregate<{ _id: string; revenue: number }>([
        { $match: { managerId: { $in: ids }, status: "Paid" } },
        { $group: { _id: "$managerId", revenue: { $sum: "$amount" } } },
      ])
      .toArray(),
  ]);

  for (const row of packageRows) {
    const stat = map.get(row._id);
    if (stat) stat.totalPackages = row.count;
  }

  for (const row of bookingRows) {
    const stat = map.get(row._id);
    if (stat) {
      stat.totalBookings = row.totalBookings;
      stat.completedEvents = row.completedEvents;
      stat.awaitingPayment = row.awaitingPayment;
    }
  }

  for (const row of revenueRows) {
    const stat = map.get(row._id);
    if (stat) stat.revenue = Math.round(row.revenue * 100) / 100;
  }

  return map;
}

export async function listManagers(query: {
  page: number;
  limit: number;
  search?: string;
  isActive?: boolean;
  approvalStatus?: ManagerApprovalStatus;
}): Promise<{
  data: AdminManager[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const { page, limit, skip } = getPagination(query.page, query.limit);
  const filter = buildUserFilter({
    search: query.search,
    isActive: query.isActive,
    role: "manager",
    base: query.approvalStatus ? approvalFilter(query.approvalStatus) : undefined,
  });

  const [total, docs] = await Promise.all([
    users().countDocuments(filter),
    users()
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
  ]);

  const ids = docs.map((doc) => doc._id.toHexString());
  const [profileDocs, statsMap] = await Promise.all([
    ids.length > 0
      ? managerProfiles().find({ userId: { $in: ids } }).toArray()
      : Promise.resolve([]),
    loadManagerStats(ids),
  ]);

  const profileMap = new Map(profileDocs.map((profile) => [profile.userId, profile]));

  const data: AdminManager[] = docs.map((doc) => {
    const id = doc._id.toHexString();
    return {
      ...serializeAdminUser(doc),
      approvalStatus: normalizeManagerApproval(doc.managerApprovalStatus),
      managerProfile: serializeManagerProfile(profileMap.get(id) ?? null),
      stats: statsMap.get(id) ?? {
        totalPackages: 0,
        totalBookings: 0,
        completedEvents: 0,
        awaitingPayment: 0,
        revenue: 0,
      },
    };
  });

  return { data, pagination: buildPagination(page, limit, total) };
}

export interface ManagerDetail extends AdminManager {
  packages: PublicPackage[];
  bookings: PublicBooking[];
}

export async function getManagerDetail(
  admin: AuthUser,
  managerId: string
): Promise<ManagerDetail> {
  const doc = await users().findOne(userLookupFilter(managerId));
  if (!doc || normalizeRole(doc.role) !== "manager") {
    throw ApiError.notFound("Catering manager not found.");
  }

  const id = doc._id.toHexString();
  const [profile, statsMap, packageList, bookingList] = await Promise.all([
    managerProfiles().findOne({ userId: id }),
    loadManagerStats([id]),
    listManagerPackages(id, { page: 1, limit: 12 }),
    listBookings(admin, {
      page: 1,
      limit: 12,
      sort: "newest",
      managerId: id,
    }),
  ]);

  return {
    ...serializeAdminUser(doc),
    approvalStatus: normalizeManagerApproval(doc.managerApprovalStatus),
    managerProfile: serializeManagerProfile(profile),
    stats: statsMap.get(id) ?? {
      totalPackages: 0,
      totalBookings: 0,
      completedEvents: 0,
      awaitingPayment: 0,
      revenue: 0,
    },
    packages: packageList.data,
    bookings: bookingList.data,
  };
}
