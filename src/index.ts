import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { ensureIndexes } from "./db/indexes.js";
import { closeDatabase, connectToDatabase } from "./db/mongo.js";
import { fileURLToPath } from "node:url";

/**
 * TypeScript dev/startup entry point.
 *
 * Root-level index.js is the canonical production entry point (loads compiled dist).
 * This module is kept for the TypeScript dev workflow (tsx/nodemon) and so that
 * dist/index.js remains a usable compiled entry. It only listens when executed
 * directly.
 */
async function main(): Promise<void> {
  try {
    await connectToDatabase();
  } catch (error) {
    console.error("[db] MongoDB connection failed:", error);
    throw error;
  }
  await ensureIndexes();

  const app = createApp();

  const server = app.listen(env.port, () => {
    console.info(`CaterPro backend server running on port ${env.port}`);
    console.info(
      `[api] CaterPro API listening on http://localhost:${env.port} (${env.nodeEnv})`
    );
    console.info(
      `[api] Features: payments=${env.payment.configured ? "enabled" : "disabled"}, assistant=${env.gemini.configured ? "enabled" : "disabled"}`
    );
  });

  let shuttingDown = false;

  const shutdown = (signal: string) => {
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

const isDirectRun =
  process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectRun) {
  main().catch((error) => {
    console.error("[api] Failed to start:", error);
    process.exit(1);
  });
}

export { main };
