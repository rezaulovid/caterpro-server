import { ObjectId, type Filter, type WithId } from "mongodb";
import {
  bookings,
  categories,
  managerProfiles,
  packages,
  users,
} from "../db/collections.js";
import { ApiError } from "../lib/http.js";
import { generateMenuItemId, toObjectId } from "../lib/ids.js";
import { buildPagination, getPagination } from "../lib/pagination.js";
import { ROLE_STORAGE_VALUES } from "../lib/roles.js";
import { escapeRegex, toSlug } from "../lib/text.js";
import {
  getInactiveManagerIds,
  isManagerEligible,
  loadUsersByIds,
} from "../lib/user-lookup.js";
import type {
  AuthUser,
  CategoryDocument,
  ManagerProfileDocument,
  MenuItem,
  PackageDocument,
  UserDocument,
} from "../types/models.js";
import type {
  CreatePackageInput,
  ListPackagesQuery,
  UpdatePackageInput,
} from "../validators/package.js";

export interface PublicPackageManager {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  avatar?: string | null;
}

export interface PublicPackage {
  id: string;
  name: string;
  description: string;
  category: string;
  categorySlug: string;
  categoryId: string;
  image: string;
  imageAlt: string;
  gallery: string[];
  pricePerPerson: number;
  minimumGuests: number;
  menuItems: MenuItem[];
  additionalInfo: string;
  featured: boolean;
  isVisible: boolean;
  status: PackageDocument["status"];
  manager: PublicPackageManager | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ManagerLookup {
  users: Map<string, UserDocument>;
  profiles: Map<string, ManagerProfileDocument>;
}

async function loadManagerLookup(
  managerIds: readonly string[]
): Promise<ManagerLookup> {
  const unique = [...new Set(managerIds.filter(Boolean))];
  const userMap = await loadUsersByIds(unique);
  const profileDocs =
    unique.length > 0
      ? await managerProfiles().find({ userId: { $in: unique } }).toArray()
      : [];
  const profileMap = new Map<string, ManagerProfileDocument>();
  for (const profile of profileDocs) {
    profileMap.set(profile.userId, profile);
  }
  return { users: userMap, profiles: profileMap };
}

function toPublicManager(
  managerId: string,
  lookup: ManagerLookup
): PublicPackageManager | null {
  const user = lookup.users.get(managerId);
  if (!user) return null;

  const profile = lookup.profiles.get(managerId);
  return {
    id: user._id.toHexString(),
    name: profile?.businessName?.trim() || user.name,
    ...(user.email ? { email: user.email } : {}),
    phone: profile?.contactNumber ?? user.phone ?? undefined,
    avatar: profile?.image ?? user.image ?? null,
  };
}

function serializePackage(
  doc: WithId<PackageDocument>,
  lookup: ManagerLookup
): PublicPackage {
  return {
    id: doc._id.toHexString(),
    name: doc.name,
    description: doc.description,
    category: doc.categoryName,
    categorySlug: doc.categorySlug,
    categoryId: doc.categoryId.toHexString(),
    image: doc.image,
    imageAlt: `${doc.name} catering package`,
    gallery: doc.gallery ?? [],
    pricePerPerson: doc.pricePerPerson,
    minimumGuests: doc.minimumGuests,
    menuItems: doc.menuItems ?? [],
    additionalInfo: doc.additionalInfo ?? "",
    featured: doc.featured,
    isVisible: doc.isVisible,
    status: doc.status,
    manager: toPublicManager(doc.managerId, lookup),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

async function resolveCategory(category: string): Promise<CategoryDocument | null> {
  const filter: Filter<CategoryDocument> = ObjectId.isValid(category)
    ? {
        $or: [
          { slug: category.toLowerCase() },
          { _id: new ObjectId(category) },
        ],
      }
    : { slug: category.toLowerCase() };

  // Allow filtering by display name as a fallback.
  const bySlug = await categories().findOne(filter);
  if (bySlug) return bySlug;

  return categories().findOne({
    name: { $regex: `^${escapeRegex(category)}$`, $options: "i" },
  });
}

/** Loads published, visible packages by id and reuses public serialization. */
export async function getPublicPackagesByIds(
  ids: ObjectId[]
): Promise<Map<string, PublicPackage>> {
  if (ids.length === 0) return new Map();
  const docs = await packages()
    .find({ _id: { $in: ids }, isVisible: true, status: "published" })
    .toArray();
  const lookup = await loadManagerLookup(docs.map((doc) => doc.managerId));
  return new Map(docs.map((doc) => [doc._id.toHexString(), serializePackage(doc, lookup)]));
}

/** Public package search with backend filtering, sorting and pagination. */
export async function listPackages(
  query: ListPackagesQuery,
  viewer?: AuthUser
): Promise<{
  data: PublicPackage[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const { page, limit, skip } = getPagination(query.page, query.limit);
  const includeHidden =
    query.includeHidden === true && viewer?.role === "admin";

  const filter: Filter<PackageDocument> = {};

  if (!includeHidden) {
    filter.isVisible = true;
    filter.status = "published";

    const inactiveManagers = await getInactiveManagerIds();
    if (inactiveManagers.length > 0) {
      if (query.managerId && inactiveManagers.includes(query.managerId)) {
        return { data: [], pagination: buildPagination(page, limit, 0) };
      }
      filter.managerId = { $nin: inactiveManagers };
    }
  } else {
    if (query.visibility === "visible") filter.isVisible = true;
    if (query.visibility === "hidden") filter.isVisible = false;
    if (query.status) filter.status = query.status;
  }

  if (query.managerId) {
    filter.managerId = query.managerId;
  }

  if (query.search) {
    const regex = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [
      { name: regex },
      { description: regex },
      { categoryName: regex },
    ];
  }

  if (query.category) {
    const category = await resolveCategory(query.category);
    if (!category) {
      return { data: [], pagination: buildPagination(page, limit, 0) };
    }
    filter.categoryId = category._id;
  }

  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    const price: Record<string, number> = {};
    if (query.minPrice !== undefined) price.$gte = query.minPrice;
    if (query.maxPrice !== undefined) price.$lte = query.maxPrice;
    filter.pricePerPerson = price;
  }

  if (query.featured !== undefined) {
    filter.featured = query.featured;
  }

  const sortMap: Record<
    ListPackagesQuery["sort"],
    Record<string, 1 | -1>
  > = {
    "price-asc": { pricePerPerson: 1, _id: 1 },
    "price-desc": { pricePerPerson: -1, _id: 1 },
    newest: { createdAt: -1, _id: -1 },
    name: { name: 1, _id: 1 },
  };

  const [total, docs] = await Promise.all([
    packages().countDocuments(filter),
    packages()
      .find(filter)
      .sort(sortMap[query.sort])
      .skip(skip)
      .limit(limit)
      .toArray(),
  ]);

  const lookup = await loadManagerLookup(docs.map((doc) => doc.managerId));

  return {
    data: docs.map((doc) => serializePackage(doc, lookup)),
    pagination: buildPagination(page, limit, total),
  };
}

export async function getPackageDetail(
  id: string,
  viewer?: AuthUser
): Promise<PublicPackage> {
  const doc = await packages().findOne({ _id: toObjectId(id, "package id") });
  if (!doc) throw ApiError.notFound("Catering package not found.");

  const isOwner =
    viewer?.role === "manager" && viewer.id === doc.managerId;
  const isAdmin = viewer?.role === "admin";

  if (!isAdmin && !isOwner) {
    if (!doc.isVisible || doc.status !== "published") {
      throw ApiError.notFound("Catering package not found.");
    }

    const manager = await loadUsersByIds([doc.managerId]);
    const managerDoc = manager.get(doc.managerId);
    if (!isManagerEligible(managerDoc)) {
      throw ApiError.notFound("Catering package not found.");
    }
  }

  const lookup = await loadManagerLookup([doc.managerId]);
  return serializePackage(doc, lookup);
}

function buildMenuItems(
  items: NonNullable<CreatePackageInput["menuItems"]>
): MenuItem[] {
  return items.map((item) => ({
    id: generateMenuItemId(),
    name: item.name,
    description: item.description ?? "",
    foodCategory: item.foodCategory,
    image: item.image ? item.image : null,
  }));
}

function assertCategory(category: CategoryDocument | null): CategoryDocument {
  if (!category) {
    throw ApiError.badRequest("The selected category does not exist.");
  }
  return category;
}

export async function createPackage(
  actor: AuthUser,
  input: CreatePackageInput
): Promise<PublicPackage> {
  const actorDocs = await loadUsersByIds([actor.id]);
  if (!isManagerEligible(actorDocs.get(actor.id))) {
    throw ApiError.forbidden(
      "Only approved and active catering managers can publish packages."
    );
  }

  const category = assertCategory(
    await categories().findOne({ _id: toObjectId(input.categoryId, "category id") })
  );

  if (!category.isActive) {
    throw ApiError.badRequest("The selected category is not active.");
  }

  const now = new Date();
  const doc: PackageDocument = {
    _id: new ObjectId(),
    managerId: actor.id,
    name: input.name,
    description: input.description,
    categoryId: category._id,
    categoryName: category.name,
    categorySlug: category.slug,
    image: input.image,
    gallery: input.gallery ?? [],
    pricePerPerson: input.pricePerPerson,
    minimumGuests: input.minimumGuests,
    menuItems: buildMenuItems(input.menuItems),
    additionalInfo: input.additionalInfo ?? "",
    featured: actor.role === "admin" ? input.featured : false,
    isVisible: input.isVisible,
    status: "published",
    createdAt: now,
    updatedAt: now,
  };

  await packages().insertOne(doc);

  const lookup = await loadManagerLookup([doc.managerId]);
  return serializePackage(doc, lookup);
}

export async function updatePackage(
  id: string,
  actor: AuthUser,
  input: UpdatePackageInput
): Promise<PublicPackage> {
  const packageId = toObjectId(id, "package id");
  const existing = await packages().findOne({ _id: packageId });
  if (!existing) throw ApiError.notFound("Catering package not found.");

  if (actor.role !== "admin" && existing.managerId !== actor.id) {
    throw ApiError.forbidden(
      "You can only edit catering packages that belong to your business."
    );
  }

  if (actor.role !== "admin") {
    const actorDocs = await loadUsersByIds([actor.id]);
    if (!isManagerEligible(actorDocs.get(actor.id))) {
      throw ApiError.forbidden(
        "Only approved and active catering managers can publish or update packages."
      );
    }
  }

  if (actor.role === "admin" && (input.isVisible === true || input.status === "published")) {
    const ownerDocs = await loadUsersByIds([existing.managerId]);
    if (!isManagerEligible(ownerDocs.get(existing.managerId))) {
      throw ApiError.forbidden(
        "This package belongs to a manager who is not approved or active."
      );
    }
  }

  if (
    actor.role === "manager" &&
    (input.isVisible === true || input.status === "published")
  ) {
    const actorDocs = await loadUsersByIds([actor.id]);
    if (!isManagerEligible(actorDocs.get(actor.id))) {
      throw ApiError.forbidden(
        "Only approved and active catering managers can publish packages."
      );
    }
  }

  const set: Partial<PackageDocument> = { updatedAt: new Date() };

  if (input.name !== undefined) set.name = input.name;
  if (input.description !== undefined) set.description = input.description;
  if (input.image !== undefined) set.image = input.image;
  if (input.gallery !== undefined) set.gallery = input.gallery;
  if (input.pricePerPerson !== undefined) {
    set.pricePerPerson = input.pricePerPerson;
  }
  if (input.minimumGuests !== undefined) set.minimumGuests = input.minimumGuests;
  if (input.additionalInfo !== undefined) {
    set.additionalInfo = input.additionalInfo;
  }
  if (input.isVisible !== undefined) set.isVisible = input.isVisible;
  if (input.menuItems !== undefined) {
    set.menuItems = buildMenuItems(input.menuItems);
  }

  // Featured placement and moderation state are admin-controlled.
  if (actor.role === "admin") {
    if (input.featured !== undefined) set.featured = input.featured;
    if (input.status !== undefined) set.status = input.status;
  }

  if (input.categoryId !== undefined) {
    const category = assertCategory(
      await categories().findOne({
        _id: toObjectId(input.categoryId, "category id"),
      })
    );
    if (!category.isActive) {
      throw ApiError.badRequest("The selected category is not active.");
    }
    set.categoryId = category._id;
    set.categoryName = category.name;
    set.categorySlug = category.slug;
  }

  const updated = await packages().findOneAndUpdate(
    { _id: packageId },
    { $set: set },
    { returnDocument: "after" }
  );
  if (!updated) throw ApiError.notFound("Catering package not found.");

  const lookup = await loadManagerLookup([updated.managerId]);
  return serializePackage(updated, lookup);
}

export interface DeletePackageResult {
  id: string;
  archived: boolean;
  deleted: boolean;
  message: string;
}

/**
 * Deletes a package only when it has never been booked. Packages referenced
 * by bookings are archived and hidden, preserving booking history and
 * historical package snapshots.
 */
export async function deletePackage(
  id: string,
  actor: AuthUser
): Promise<DeletePackageResult> {
  const packageId = toObjectId(id, "package id");
  const existing = await packages().findOne({ _id: packageId });
  if (!existing) throw ApiError.notFound("Catering package not found.");

  if (actor.role !== "admin" && existing.managerId !== actor.id) {
    throw ApiError.forbidden(
      "You can only delete catering packages that belong to your business."
    );
  }

  const bookingCount = await bookings().countDocuments({ packageId });

  if (bookingCount > 0) {
    await packages().updateOne(
      { _id: packageId },
      {
        $set: {
          status: "archived",
          isVisible: false,
          featured: false,
          updatedAt: new Date(),
        },
      }
    );

    return {
      id: packageId.toHexString(),
      archived: true,
      deleted: false,
      message:
        "This package has booking history, so it was archived and hidden instead of deleted. Existing bookings are unchanged.",
    };
  }

  await packages().deleteOne({ _id: packageId });

  return {
    id: packageId.toHexString(),
    archived: false,
    deleted: true,
    message: "Package deleted.",
  };
}

/** Lists the authenticated manager's own packages, including hidden ones. */
export async function listManagerPackages(
  managerId: string,
  query: Pick<
    ListPackagesQuery,
    "page" | "limit" | "search" | "category" | "visibility" | "status"
  > & { sort?: ListPackagesQuery["sort"] }
): Promise<{
  data: PublicPackage[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const { page, limit, skip } = getPagination(query.page, query.limit);
  const filter: Filter<PackageDocument> = { managerId };

  if (query.search) {
    const regex = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [
      { name: regex },
      { description: regex },
      { categoryName: regex },
    ];
  }

  if (query.category) {
    const category = await resolveCategory(query.category);
    if (!category) {
      return { data: [], pagination: buildPagination(page, limit, 0) };
    }
    filter.categoryId = category._id;
  }

  if (query.visibility === "visible") filter.isVisible = true;
  if (query.visibility === "hidden") filter.isVisible = false;
  if (query.status) filter.status = query.status;

  const sortMap: Record<
    ListPackagesQuery["sort"],
    Record<string, 1 | -1>
  > = {
    "price-asc": { pricePerPerson: 1, _id: 1 },
    "price-desc": { pricePerPerson: -1, _id: 1 },
    newest: { createdAt: -1, _id: -1 },
    name: { name: 1, _id: 1 },
  };

  const [total, docs] = await Promise.all([
    packages().countDocuments(filter),
    packages()
      .find(filter)
      .sort(sortMap[query.sort ?? "newest"])
      .skip(skip)
      .limit(limit)
      .toArray(),
  ]);

  const lookup = await loadManagerLookup([managerId]);
  return {
    data: docs.map((doc) => serializePackage(doc, lookup)),
    pagination: buildPagination(page, limit, total),
  };
}

export function slugForCategoryName(name: string): string {
  return toSlug(name);
}

/** Used by the assistant to build trusted package context. */
export async function getAssistantPackageContext(limit = 40): Promise<
  Array<{
    id: string;
    name: string;
    description: string;
    category: string;
    pricePerPerson: number;
    minimumGuests: number;
    menuItems: Array<{
      name: string;
      description: string;
      foodCategory: string;
    }>;
    managerName: string | null;
  }>
> {
  const inactiveManagers = await getInactiveManagerIds();
  const filter: Filter<PackageDocument> = {
    isVisible: true,
    status: "published",
    ...(inactiveManagers.length > 0
      ? { managerId: { $nin: inactiveManagers } }
      : {}),
  };

  const docs = await packages()
    .find(filter)
    .sort({ featured: -1, createdAt: -1 })
    .limit(limit)
    .toArray();

  const lookup = await loadManagerLookup(docs.map((doc) => doc.managerId));

  return docs.map((doc) => ({
    id: doc._id.toHexString(),
    name: doc.name,
    description: doc.description,
    category: doc.categoryName,
    pricePerPerson: doc.pricePerPerson,
    minimumGuests: doc.minimumGuests,
    menuItems: (doc.menuItems ?? []).map((item) => ({
      name: item.name,
      description: item.description,
      foodCategory: item.foodCategory,
    })),
    managerName: toPublicManager(doc.managerId, lookup)?.name ?? null,
  }));
}

export function managerExists(managerId: string): Promise<boolean> {
  return users()
    .countDocuments({
      role: { $in: [...ROLE_STORAGE_VALUES.manager] },
      isActive: { $ne: false },
      banned: { $ne: true },
      $or: [
        ...(ObjectId.isValid(managerId)
          ? [{ _id: new ObjectId(managerId) }]
          : []),
        { id: managerId },
      ],
    })
    .then((count) => count > 0);
}
