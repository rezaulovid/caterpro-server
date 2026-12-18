import type { Filter } from "mongodb";
import { ObjectId } from "mongodb";
import type { RequestHandler } from "express";
import { users } from "../db/collections.js";
import { ApiError, asyncHandler } from "../lib/http.js";
import { verifyAuthToken } from "../lib/jwt.js";
import type { AuthUser, Role, UserDocument } from "../types/models.js";

function normalizeRole(value: unknown): Role {
  if (value === "admin" || value === "manager") return value;
  return "customer";
}

function readBearerToken(header: string | undefined): string | null {
  if (!header) return null;

  const [scheme, token] = header.split(" ");
  if (!scheme || scheme.toLowerCase() !== "bearer" || !token) return null;

  return token.trim() || null;
}

function readSubject(payload: Record<string, unknown>): string | null {
  if (typeof payload.sub === "string" && payload.sub.length > 0) {
    return payload.sub;
  }

  if (typeof payload.id === "string" && payload.id.length > 0) {
    return payload.id;
  }

  return null;
}

/**
 * Resolves a bearer token to a live user record.
 *
 * The JWT proves identity; role and activation state are always read from the
 * database so a stale token cannot retain elevated permissions.
 */
async function resolveUserFromToken(token: string): Promise<AuthUser> {
  let payload: Record<string, unknown>;

  try {
    payload = (await verifyAuthToken(token)) as Record<string, unknown>;
  } catch (error) {
    console.warn("[auth] Token verification failed:", (error as Error).message);
    throw ApiError.unauthorized("Your session is invalid or has expired. Please sign in again.");
  }

  const subject = readSubject(payload);
  if (!subject) {
    throw ApiError.unauthorized("Your session token is missing a user id.");
  }

  const filter: Filter<UserDocument> = ObjectId.isValid(subject)
    ? { $or: [{ _id: new ObjectId(subject) }, { id: subject }] }
    : { id: subject };

  const user = await users().findOne(filter);

  if (!user) {
    throw ApiError.unauthorized("Your account could not be found. Please sign in again.");
  }

  if (user.isActive === false || user.banned === true) {
    throw ApiError.forbidden("This account has been deactivated. Please contact support.");
  }

  return {
    id: user._id.toHexString(),
    name: user.name,
    email: user.email,
    role: normalizeRole(user.role),
    image: user.image ?? null,
  };
}

/** Requires a valid BetterAuth JWT and attaches `req.user`. */
export const authenticate: RequestHandler = asyncHandler(
  async (req, _res, next) => {
    const token = readBearerToken(req.headers.authorization);

    if (!token) {
      throw ApiError.unauthorized("Authentication is required.");
    }

    req.user = await resolveUserFromToken(token);
    next();
  }
);

/**
 * Attaches `req.user` when a valid token is present and otherwise continues
 * anonymously. Used by public endpoints that reveal extra fields to owners.
 */
export const optionalAuthenticate: RequestHandler = asyncHandler(
  async (req, _res, next) => {
    const token = readBearerToken(req.headers.authorization);

    if (!token) {
      next();
      return;
    }

    try {
      req.user = await resolveUserFromToken(token);
    } catch {
      // Invalid/expired tokens are treated as anonymous on public routes.
      req.user = undefined;
    }

    next();
  }
);

/** Restricts a route to the given roles. Must run after `authenticate`. */
export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) {
      next(ApiError.unauthorized("Authentication is required."));
      return;
    }

    if (!roles.includes(req.user.role)) {
      next(
        ApiError.forbidden(
          "Your account does not have permission to access this resource."
        )
      );
      return;
    }

    next();
  };
}

/** Asserts `req.user` exists and returns it, narrowing the type. */
export function currentUser(req: { user?: AuthUser }): AuthUser {
  if (!req.user) {
    throw ApiError.unauthorized("Authentication is required.");
  }

  return req.user;
}
