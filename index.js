import "dotenv/config";

import { createApp } from "./dist/app.js";
import { env } from "./dist/config/env.js";
import { ensureIndexes } from "./dist/db/indexes.js";
import { closeDatabase, connectToDatabase } from "./dist/db/mongo.js";
import { fileURLToPath } from "node:url";

/**
 * Root production entry point.
 *
 * - Loads environment configuration (dotenv + validated env module).
 * - Imports the compiled Express application from dist/.
 * - Initializes MongoDB once and reuses the connection.
 * - Starts the HTTP server for local/traditional hosting.
 * - Exports a Vercel-compatible handler for serverless deployment.
 */
const app = createApp();

let dbReady = false;
let dbInitPromise = null;

async function initDatabase() {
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

async function startServer() {
  try {
    await initDatabase();
  } catch (error) {
    console.error("[db] MongoDB connection failed:", error);
    process.exit(1);
  }

  const port = Number(process.env.PORT) || env.port || 5000;
  const server = app.listen(port, () => {
    console.info(`CaterPro backend server running on port ${port}`);
    console.info(
      `[api] CaterPro API listening on http://localhost:${port} (${env.nodeEnv})`
    );
    console.info(
      `[api] Features: payments=${env.payment.configured ? "enabled" : "disabled"}, assistant=${env.gemini.configured ? "enabled" : "disabled"}`
    );
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`[api] ${signal} received, shutting down...`);

    const forceExit = setTimeout(() => {
      console.error("[api] Shutdown timed out; forcing exit.");
      process.exit(1);
    }, 10_000);
    forceExit.unref();

    server.close(() => {
      void closeDatabase()
        .catch((error) => console.error("[api] Error closing MongoDB:", error))
        .finally(() => {
          clearTimeout(forceExit);
          process.exit(0);
        });
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

// Vercel serverless handler: ensure DB is initialized per cold start, then
// delegate to the Express app. No app.listen() is called in this path.
export default async function handler(req, res) {
  await initDatabase();
  return app(req, res);
}

const isDirectRun =
  process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectRun && !process.env.VERCEL) {
  startServer().catch((error) => {
    console.error("[api] Failed to start:", error);
    process.exit(1);
  });
}
