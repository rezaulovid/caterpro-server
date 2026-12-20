import { ObjectId } from "mongodb";
import { auditLogs } from "../db/collections.js";

export async function recordAudit(input: {
  actorId: string;
  action: string;
  targetId: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await auditLogs().insertOne({
      _id: new ObjectId(),
      actorId: input.actorId,
      action: input.action,
      targetId: input.targetId,
      details: input.details ?? {},
      createdAt: new Date(),
    });
  } catch (error) {
    console.error("[audit] Failed to record audit entry:", error);
  }
}
