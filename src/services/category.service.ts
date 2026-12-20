import { ObjectId, type Filter } from "mongodb";
import { categories, packages } from "../db/collections.js";
import { ApiError } from "../lib/http.js";
import { toObjectId } from "../lib/ids.js";
import { escapeRegex, toSlug } from "../lib/text.js";
import type { CategoryDocument } from "../types/models.js";
import type {
  CreateCategoryInput,
  UpdateCategoryInput,
} from "../validators/category.js";

export interface PublicCategory {
  id: string;
  name: string;
  slug: string;
  description: string;
  image: string | null;
  icon: string | null;
  isActive: boolean;
  /** Publicly listed packages in this category. */
  packageCount?: number;
  /** Every package referencing this category (including hidden/archived). */
  totalPackageCount?: number;
  createdAt: Date | null;
  updatedAt: Date | null;
}

function serializeCategory(
  doc: CategoryDocument,
  packageCount?: number,
  totalPackageCount?: number
): PublicCategory {
  return {
    id: doc._id.toHexString(),
    name: doc.name,
    slug: doc.slug,
    description: doc.description,
    image: doc.image ?? null,
    icon: doc.icon ?? null,
    isActive: doc.isActive,
    ...(packageCount !== undefined ? { packageCount } : {}),
    ...(totalPackageCount !== undefined ? { totalPackageCount } : {}),
    createdAt: doc.createdAt ?? null,
    updatedAt: doc.updatedAt ?? null,
  };
}

export async function listCategories(
  includeInactive = false
): Promise<PublicCategory[]> {
  const filter: Filter<CategoryDocument> = includeInactive
    ? {}
    : { isActive: true };

  const docs = await categories()
    .find(filter)
    .sort({ name: 1 })
    .toArray();

  const [counts, totalCounts] = await Promise.all([
    packages()
      .aggregate<{ _id: ObjectId; count: number }>([
        {
          $match: {
            isVisible: true,
            status: "published",
          },
        },
        { $group: { _id: "$categoryId", count: { $sum: 1 } } },
      ])
      .toArray(),
    packages()
      .aggregate<{ _id: ObjectId; count: number }>([
        { $group: { _id: "$categoryId", count: { $sum: 1 } } },
      ])
      .toArray(),
  ]);

  const countMap = new Map(
    counts.map((entry) => [entry._id.toHexString(), entry.count])
  );
  const totalCountMap = new Map(
    totalCounts.map((entry) => [entry._id.toHexString(), entry.count])
  );

  return docs.map((doc) => {
    const id = doc._id.toHexString();
    return serializeCategory(
      doc,
      countMap.get(id) ?? 0,
      totalCountMap.get(id) ?? 0
    );
  });
}

export async function createCategory(
  input: CreateCategoryInput
): Promise<PublicCategory> {
  const slug = input.slug ?? toSlug(input.name);
  if (!slug) throw ApiError.badRequest("Enter a valid category name.");

  const duplicate = await categories().findOne({
    $or: [{ slug }, { name: { $regex: `^${escapeRegex(input.name)}$`, $options: "i" } }],
  });
  if (duplicate) {
    throw ApiError.conflict("A category with that name or slug already exists.");
  }

  const now = new Date();
  const doc: CategoryDocument = {
    _id: new ObjectId(),
    name: input.name,
    slug,
    description: input.description,
    image: input.image ? input.image : null,
    icon: input.icon ? input.icon : null,
    isActive: input.isActive,
    createdAt: now,
    updatedAt: now,
  };

  await categories().insertOne(doc);
  return serializeCategory(doc, 0, 0);
}

export async function updateCategory(
  id: string,
  input: UpdateCategoryInput
): Promise<PublicCategory> {
  const categoryId = toObjectId(id, "category id");
  const existing = await categories().findOne({ _id: categoryId });
  if (!existing) throw ApiError.notFound("Category not found.");

  const set: Partial<CategoryDocument> = { updatedAt: new Date() };

  if (input.name !== undefined) set.name = input.name;
  if (input.description !== undefined) set.description = input.description;
  if (input.isActive !== undefined) set.isActive = input.isActive;
  if (input.image !== undefined) set.image = input.image ? input.image : null;
  if (input.icon !== undefined) set.icon = input.icon ? input.icon : null;

  if (input.slug !== undefined) {
    const duplicate = await categories().findOne({
      slug: input.slug,
      _id: { $ne: categoryId },
    });
    if (duplicate) {
      throw ApiError.conflict("Another category already uses that slug.");
    }
    set.slug = input.slug;
  } else if (input.name !== undefined && input.name !== existing.name) {
    set.slug = toSlug(input.name);
  }

  const updated = await categories().findOneAndUpdate(
    { _id: categoryId },
    { $set: set },
    { returnDocument: "after" }
  );
  if (!updated) throw ApiError.notFound("Category not found.");

  // Keep denormalised package category labels in sync.
  if (updated.name !== existing.name || updated.slug !== existing.slug) {
    await packages().updateMany(
      { categoryId },
      {
        $set: {
          categoryName: updated.name,
          categorySlug: updated.slug,
          updatedAt: new Date(),
        },
      }
    );
  }

  const [count, totalCount] = await Promise.all([
    packages().countDocuments({
      categoryId,
      isVisible: true,
      status: "published",
    }),
    packages().countDocuments({ categoryId }),
  ]);

  return serializeCategory(updated, count, totalCount);
}

export async function deleteCategory(id: string): Promise<{ id: string }> {
  const categoryId = toObjectId(id, "category id");
  const existing = await categories().findOne({ _id: categoryId });
  if (!existing) throw ApiError.notFound("Category not found.");

  const packageCount = await packages().countDocuments({ categoryId });
  if (packageCount > 0) {
    throw ApiError.conflict(
      "This category is used by existing packages. Deactivate it instead of deleting it."
    );
  }

  await categories().deleteOne({ _id: categoryId });
  return { id: categoryId.toHexString() };
}
