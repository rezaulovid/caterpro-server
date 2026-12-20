import type { Role } from "../types/models.js";

/**
 * Role aliases accepted from stored BetterAuth users. The existing Next.js
 * client configures BetterAuth's admin plugin with `catering_manager`, while
 * this API exposes the canonical role as `manager`.
 */
const ROLE_ALIASES: Record<string, Role> = {
  admin: "admin",
  administrator: "admin",
  manager: "manager",
  catering_manager: "manager",
  cateringmanager: "manager",
  customer: "customer",
  user: "customer",
};

const ROLE_PRIORITY: readonly Role[] = ["admin", "manager", "customer"];

/** Stored `user.role` values that map to each canonical API role. */
export const ROLE_STORAGE_VALUES: Record<Role, readonly string[]> = {
  admin: ["admin", "administrator"],
  manager: ["manager", "catering_manager", "cateringmanager"],
  customer: ["customer", "user"],
};

/**
 * Canonical value written to `user.role`. Manager uses the BetterAuth admin
 * plugin role key (`catering_manager`) so the client's access control and
 * session role handling stay consistent.
 */
export const ROLE_STORAGE_VALUE: Record<Role, string> = {
  admin: "admin",
  manager: "catering_manager",
  customer: "customer",
};

/**
 * Normalises a stored role (including comma-separated BetterAuth multi-roles)
 * into one of CaterPro's three roles. Unknown or missing values fall back to
 * the least-privileged `customer` role.
 */
export function normalizeRole(value: unknown): Role {
  if (typeof value !== "string") return "customer";

  const roles = value
    .split(",")
    .map((part) => ROLE_ALIASES[part.trim().toLowerCase().replace(/[\s-]+/g, "_")])
    .filter((part): part is Role => Boolean(part));

  return ROLE_PRIORITY.find((candidate) => roles.includes(candidate)) ?? "customer";
}
