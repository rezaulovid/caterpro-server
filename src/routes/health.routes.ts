import { Router } from "express";
import { env } from "../config/env.js";
import { getDb } from "../db/mongo.js";
import { asyncHandler, sendData } from "../lib/http.js";

export const healthRouter = Router();

healthRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    let database: "connected" | "unavailable" = "unavailable";

    try {
      await getDb().command({ ping: 1 });
      database = "connected";
    } catch (error) {
      console.error("[health] Database ping failed:", error);
    }

    sendData(res, {
      status: database === "connected" ? "ok" : "degraded",
      service: "caterpro-api",
      environment: env.nodeEnv,
      database,
      features: {
        payments: env.payment.configured,
        assistant: env.gemini.configured,
        email: env.email.configured,
      },
      timestamp: new Date().toISOString(),
    });
  })
);
