import type { NextFunction, Request, Response } from "express";
import {
  MongoServerError,
  MongoServerSelectionError,
} from "mongodb";
import { ApiError } from "../lib/http.js";

export function notFoundHandler(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  next(
    new ApiError(
      404,
      `Route ${req.method} ${req.originalUrl} was not found.`,
      { code: "ROUTE_NOT_FOUND" }
    )
  );
}

export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (
    error instanceof SyntaxError &&
    "body" in (error as { body?: unknown })
  ) {
    res.status(400).json({
      success: false,
      error: {
        message: "The request body contains invalid JSON.",
        code: "INVALID_JSON",
      },
    });
    return;
  }

  if (error instanceof ApiError) {
    res.status(error.status).json({
      success: false,
      error: {
        message: error.message,
        code: error.code,
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
    });
    return;
  }

  if (error instanceof MongoServerError && error.code === 11000) {
    res.status(409).json({
      success: false,
      error: {
        message: "That record already exists.",
        code: "DUPLICATE_KEY",
      },
    });
    return;
  }

  if (error instanceof MongoServerSelectionError) {
    res.status(503).json({
      success: false,
      error: {
        message: "The database is temporarily unavailable.",
        code: "DATABASE_UNAVAILABLE",
      },
    });
    return;
  }

  console.error("[api] Unhandled error:", error);

  res.status(500).json({
    success: false,
    error: {
      message: "An unexpected server error occurred.",
      code: "INTERNAL_ERROR",
    },
  });
}
