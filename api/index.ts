import "dotenv/config";

import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { ensureIndexes } from "../src/db/indexes.js";
import { closeDatabase, connectToDatabase } from "../src/db/mongo.js";
import { fileURLToPath } from "node:url";

/**
 * Vercel serverless entry point.
 *
 * Vercel's @vercel/node compiles this TypeScript function directly. Keeping the
 * handler in api/ (TS source) avoids depending on prebuilt dist/ artifacts in
 * serverless builds while preserving the same app/config/db modules.
 */
const app = createApp();

let dbReady = false;
let dbInitPromise: Promise<void> | null = null;

async function initDatabase(): Promise<void> {
  if (dbReady) return;
  if (!dbInitPromise) {
    dbInitPromise = (async () => {
      await connectToDatabase();
      await ensureIndexes();
      dbReady = true;
      console.info("[db] MongoDB connection ready.");
    })().catch((error) => {
      dbInitPromise = null;
      throw error;
    });
  }
  return dbInitPromise;
}

export default async function handler(req: unknown, res: unknown) {
  await initDatabase();
  return (app as any)(req, res);
}

// Allow local invocation for smoke tests.
const isDirectRun =
  process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectRun && !process.env.VERCEL) {
  (async () => {
    await initDatabase();
    const port = Number(process.env.PORT) || env.port || 5000;
    const server = (app as any).listen(port, () => {
      console.info(`CaterPro backend server running on port ${port}`);
    });
    const shutdown = (signal: string) => {
      console.info(`[api] ${signal} received, shutting down...`);
      server.close(() => {
        void closeDatabase().finally(() => process.exit(0));
      });
    };
    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
  })().catch((error) => {
    console.error("[api] Failed to start:", error);
    process.exit(1);
  });
}
