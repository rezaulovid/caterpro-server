import type { ZodType } from "zod";
import { ApiError } from "../lib/http.js";

function formatIssues(error: { issues: { path: PropertyKey[]; message: string }[] }) {
  return error.issues.map((issue) => ({
    field: issue.path.map(String).join(".") || "body",
    message: issue.message,
  }));
}

/** Parses request input with Zod and throws a 422 ApiError on failure. */
export function parseInput<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);

  if (!result.success) {
    throw ApiError.validation(formatIssues(result.error));
  }

  return result.data;
}
