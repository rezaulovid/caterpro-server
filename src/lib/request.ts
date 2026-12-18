import type { Request } from "express";
import { ApiError } from "./http.js";

/** Reads a required route parameter, narrowing away undefined. */
export function param(req: Request, name: string): string {
  const value = (req.params as Record<string, string | undefined>)[name];

  if (typeof value !== "string" || value.length === 0) {
    throw ApiError.badRequest(`Missing route parameter "${name}".`);
  }

  return value;
}

/** Safely reads a request body/query as a plain record. */
export function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }

  return {};
}

export function requestQuery(req: Request): unknown {
  return req.query;
}
