
import "dotenv/config";

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { createApp } from "../src/app.js";
import { ensureIndexes } from "../src/db/indexes.js";
import { connectToDatabase } from "../src/db/mongo.js";

const app = createApp();

let dbInitPromise: Promise<void> | null = null;

async function initDatabase(): Promise<void> {
  if (!dbInitPromise) {
    dbInitPromise = (async () => {
      await connectToDatabase();
      await ensureIndexes();
      console.info("[db] MongoDB connection ready.");
    })().catch((error) => {
      dbInitPromise = null;
      throw error;
    });
  }

  return dbInitPromise;
}

export default async function handler(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  try {
    await initDatabase();
    app(req, res);
  } catch (error) {
    console.error("[api] Initialization failed:", error);

    if (!res.headersSent) {
      res.status(503).json({
        success: false,
        error: {
          message: "Backend service is temporarily unavailable.",
          code: "SERVICE_UNAVAILABLE",
        },
      });
    }
  }
}
