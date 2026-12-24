import { ObjectId } from "mongodb";
import { users } from "../db/collections.js";
import { ROLE_STORAGE_VALUES } from "./roles.js";
import type { UserDocument } from "../types/models.js";

/** Batch-loads users keyed by both `_id` hex and any `id` field. */
export async function loadUsersByIds(
  ids: readonly string[]
): Promise<Map<string, UserDocument>> {
  const map = new Map<string, UserDocument>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return map;

  const objectIds = unique
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));

  const docs = await users()
    .find({
      $or: [
        ...(objectIds.length > 0 ? [{ _id: { $in: objectIds } }] : []),
        { id: { $in: unique } },
      ],
    })
    .toArray();

  for (const doc of docs) {
    map.set(doc._id.toHexString(), doc);
    if (doc.id) map.set(doc.id, doc);
  }

  return map;
}

/** Returns ids of deactivated managers so their packages can be hidden. */
export async function getInactiveManagerIds(): Promise<string[]> {
  const docs = await users()
    .find(
      {
        role: { $in: [...ROLE_STORAGE_VALUES.manager] },
        $or: [
          { isActive: false },
          { banned: true },
          { managerApprovalStatus: "pending" },
          { managerApprovalStatus: "rejected" },
        ],
      },
      { projection: { _id: 1, id: 1 } }
    )
    .toArray();

  const ids: string[] = [];
  for (const doc of docs) {
    if (doc.id) ids.push(doc.id);
    ids.push(doc._id.toHexString());
  }

  return ids;
}

export function isManagerEligible(
  manager:
    | Pick<UserDocument, "role" | "isActive" | "banned" | "managerApprovalStatus">
    | null
    | undefined
): manager is UserDocument {
  if (!manager) return false;
  if (!["manager", "catering_manager"].includes(String(manager.role))) return false;
  if (manager.isActive === false || manager.banned === true) return false;
  return (
    manager.managerApprovalStatus === undefined ||
    manager.managerApprovalStatus === null ||
    manager.managerApprovalStatus === "approved" ||
    (typeof manager.managerApprovalStatus === "string" &&
      !["pending", "rejected"].includes(manager.managerApprovalStatus))
  );
}
