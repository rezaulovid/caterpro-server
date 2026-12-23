import { Router } from "express";
import { z } from "zod";
import { asyncHandler, sendData } from "../lib/http.js";
import {
  authenticate,
  currentUser,
  requireRole,
} from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import {
  getAdminOverview,
  getBookingsPerManager,
  getCustomerOverview,
  getManagerOverview,
  getMonthlyRevenue,
  getPopularPackages,
  getStatusDistribution,
  getAdminTransactionSummary,
  getManagerTransactionSummary,
} from "../services/analytics.service.js";

export const analyticsRouter = Router();

analyticsRouter.use(authenticate);

const rangeQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(24).default(12),
});

const popularQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

// ----- Customer -----------------------------------------------------------

analyticsRouter.get(
  "/customer/overview",
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    sendData(res, await getCustomerOverview(currentUser(req)));
  })
);

// ----- Manager ------------------------------------------------------------

analyticsRouter.get(
  "/manager/overview",
  requireRole("manager"),
  asyncHandler(async (req, res) => {
    sendData(res, await getManagerOverview(currentUser(req)));
  })
);

analyticsRouter.get(
  "/manager/monthly-revenue",
  requireRole("manager"),
  asyncHandler(async (req, res) => {
    const query = parseInput(rangeQuerySchema, req.query);
    const data = await getMonthlyRevenue(
      { managerId: currentUser(req).id },
      query.months
    );
    sendData(res, data);
  })
);

analyticsRouter.get(
  "/manager/status-distribution",
  requireRole("manager"),
  asyncHandler(async (req, res) => {
    const data = await getStatusDistribution({ managerId: currentUser(req).id });
    sendData(res, data);
  })
);

analyticsRouter.get(
  "/manager/popular-packages",
  requireRole("manager"),
  asyncHandler(async (req, res) => {
    const query = parseInput(popularQuerySchema, req.query);
    sendData(
      res,
      await getPopularPackages(
        { managerId: currentUser(req).id },
        query.limit
      )
    );
  })
);

analyticsRouter.get(
  "/manager/awaiting-payments",
  requireRole("manager"),
  asyncHandler(async (req, res) => {
    sendData(
      res,
      await getManagerTransactionSummary(currentUser(req).id)
    );
  })
);

// ----- Admin --------------------------------------------------------------

analyticsRouter.get(
  "/admin/overview",
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    sendData(res, await getAdminOverview(currentUser(req)));
  })
);

analyticsRouter.get(
  "/admin/monthly-revenue",
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const query = parseInput(rangeQuerySchema, req.query);
    sendData(res, await getMonthlyRevenue({}, query.months));
  })
);

analyticsRouter.get(
  "/admin/status-distribution",
  requireRole("admin"),
  asyncHandler(async (_req, res) => {
    sendData(res, await getStatusDistribution({}));
  })
);

analyticsRouter.get(
  "/admin/popular-packages",
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const query = parseInput(popularQuerySchema, req.query);
    sendData(res, await getPopularPackages({}, query.limit));
  })
);

analyticsRouter.get(
  "/admin/bookings-per-manager",
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const query = parseInput(popularQuerySchema, req.query);
    sendData(res, await getBookingsPerManager(query.limit));
  })
);

analyticsRouter.get(
  "/admin/awaiting-payments",
  requireRole("admin"),
  asyncHandler(async (_req, res) => {
    sendData(res, await getAdminTransactionSummary());
  })
);
