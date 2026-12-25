import cors from "cors";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import morgan from "morgan";
import { env } from "./config/env.js";
import { ApiError } from "./lib/http.js";
import { errorHandler, notFoundHandler } from "./middleware/error.js";
import { apiRouter } from "./routes/index.js";

type HelmetMiddlewareFactory = () => express.RequestHandler;

/** Builds the Express application (kept separate for testability). */
export function createApp(): express.Express {
  const app = express();

  app.disable("x-powered-by");

  if (env.isProduction) {
    app.set("trust proxy", 1);
  }

  // helmet@8 bundles its own types; the defensive resolution guards the
  // NodeNext/CJS-interop edge case seen on clean Vercel installs
  // (TS2349: typeof import("helmet") has no call signatures).
  const helmetModule = helmet as unknown as
    | HelmetMiddlewareFactory
    | { default?: HelmetMiddlewareFactory };
  const helmetMiddleware: HelmetMiddlewareFactory =
    typeof helmetModule === "function"
      ? helmetModule
      : (helmetModule.default as HelmetMiddlewareFactory);
  app.use(helmetMiddleware());

  const corsMiddleware = cors({
    origin(origin, callback) {
      // Requests without an Origin header (curl, health checks) pass through.
      if (!origin) {
        callback(null, true);
        return;
      }

      const normalised = origin.replace(/\/+$/, "");
      if (env.clientOrigins.includes(normalised)) {
        callback(null, true);
        return;
      }

      callback(
        new ApiError(
          403,
          "This origin is not allowed to access the CaterPro API.",
          { code: "CORS_ORIGIN_DENIED" }
        )
      );
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    maxAge: 86_400,
  });

  // SSLCommerz redirects and IPN notifications originate from the gateway, not
  // the CaterPro frontend. They are authenticated by the IPN signature and
  // server-side gateway validation rather than browser-origin rules.
  const gatewayNotificationPath =
    /^\/api\/payments\/(?:ipn|callback\/(?:success|fail|cancel))\/?$/i;
  app.use((req, res, next) => {
    if (gatewayNotificationPath.test(req.path)) {
      next();
      return;
    }
    corsMiddleware(req, res, next);
  });

  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: false, limit: "1mb" }));

  if (!env.isProduction && env.nodeEnv !== "test") {
    app.use(morgan("dev"));
  }

  // Broad protection against abusive traffic (in addition to route limits).
  app.use(
    "/api",
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: env.isProduction ? 600 : 2000,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      handler: (_req, res) => {
        res.status(429).json({
          success: false,
          error: {
            message: "Too many requests. Please try again later.",
            code: "RATE_LIMITED",
          },
        });
      },
    })
  );

  app.get("/", (_req, res) => {
    res.json({
      success: true,
      message: "CaterPro API is running!",
      status: "healthy",
    });
  });

  app.use("/api", apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
