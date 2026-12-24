import { Router } from "express";
import { z } from "zod";
import { asyncHandler, sendData, sendList } from "../lib/http.js";
import { authenticate, currentUser, requireRole } from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import {
  getManagerDashboard,
  getManagerTransactionSummary,
} from "../services/analytics.service.js";
import { getManagerCalendar } from "../services/calendar.service.js";
import { listManagerReviews } from "../services/review.service.js";
import { listManagerPackages } from "../services/package.service.js";
import { listPackagesQuerySchema } from "../validators/package.js";

export const managerRouter = Router();

managerRouter.use(authenticate, requireRole("manager"));

const overviewQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(12).default(12),
});

/** Aggregated manager overview scoped to the authenticated manager. */
managerRouter.get(
  "/overview",
  asyncHandler(async (req, res) => {
    const query = parseInput(overviewQuerySchema, req.query);
    sendData(res, await getManagerDashboard(currentUser(req), query.months));
  })
);

/** Payment summary scoped to the authenticated manager's transactions. */
managerRouter.get(
  "/payments/summary",
  asyncHandler(async (req, res) => {
    sendData(
      res,
      await getManagerTransactionSummary(currentUser(req).id)
    );
  })
);

/**
 * List the authenticated manager's own packages, including hidden ones.
 * Supports search, category, visibility, status and sort filters.
 */
managerRouter.get(
  "/packages",
  asyncHandler(async (req, res) => {
    const query = parseInput(listPackagesQuerySchema, req.query);
    const result = await listManagerPackages(currentUser(req).id, query);
    sendList(res, result.data, result.pagination);
  })
);

const calendarQuerySchema = z.object({
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
});

/** Manager-scoped event calendar within a date range (YYYY-MM-DD). */
managerRouter.get(
  "/calendar",
  asyncHandler(async (req, res) => {
    const query = parseInput(calendarQuerySchema, req.query);
    const result = await getManagerCalendar(currentUser(req), query);
    sendData(res, result.data, 200, { range: result.range });
  })
);

/** Reviews received by the authenticated manager's business. */
managerRouter.get(
  "/reviews",
  asyncHandler(async (req, res) => {
    const data = await listManagerReviews(currentUser(req).id);
    sendData(res, data);
  })
);
