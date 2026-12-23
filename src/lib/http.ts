import type { NextFunction, Request, RequestHandler, Response } from "express";

/** Error with an HTTP status and a machine-readable code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(
    status: number,
    message: string,
    options?: { code?: string; details?: unknown; cause?: unknown }
  ) {
    super(message, { cause: options?.cause });
    this.name = "ApiError";
    this.status = status;
    this.code = options?.code ?? defaultCode(status);
    this.details = options?.details;
  }

  static badRequest(message: string, details?: unknown): ApiError {
    return new ApiError(400, message, { code: "BAD_REQUEST", details });
  }

  static unauthorized(message = "Authentication is required."): ApiError {
    return new ApiError(401, message, { code: "UNAUTHORIZED" });
  }

  static forbidden(message = "You do not have permission to do that."): ApiError {
    return new ApiError(403, message, { code: "FORBIDDEN" });
  }

  static notFound(message = "The requested resource was not found."): ApiError {
    return new ApiError(404, message, { code: "NOT_FOUND" });
  }

  static conflict(message: string, details?: unknown): ApiError {
    return new ApiError(409, message, { code: "CONFLICT", details });
  }

  static validation(details: unknown): ApiError {
    return new ApiError(422, "Please correct the highlighted fields.", {
      code: "VALIDATION_ERROR",
      details,
    });
  }

  static unavailable(message: string): ApiError {
    return new ApiError(503, message, { code: "SERVICE_UNAVAILABLE" });
  }

  static internal(message = "An unexpected server error occurred."): ApiError {
    return new ApiError(500, message, { code: "INTERNAL_ERROR" });
  }
}

function defaultCode(status: number): string {
  switch (status) {
    case 400:
      return "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "CONFLICT";
    case 422:
      return "VALIDATION_ERROR";
    case 503:
      return "SERVICE_UNAVAILABLE";
    default:
      return "INTERNAL_ERROR";
  }
}

/** Wraps async route handlers so rejected promises reach the error middleware. */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    void Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function sendData<T>(
  res: Response,
  data: T,
  status = 200,
  extra?: Record<string, unknown>
): void {
  res.status(status).json({ success: true, data, ...extra });
}

export function sendList<T>(
  res: Response,
  data: T[],
  pagination: {
    page: number;
    currentPage?: number;
    limit: number;
    total: number;
    totalItems?: number;
    totalPages: number;
  }
): void {
  res.status(200).json({
    success: true,
    data,
    pagination: {
      ...pagination,
      currentPage: pagination.currentPage ?? pagination.page,
      totalItems: pagination.totalItems ?? pagination.total,
    },
  });
}
