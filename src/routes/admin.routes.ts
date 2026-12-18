import { Router } from "express";
import { asyncHandler, sendData, sendList } from "../lib/http.js";
import { param } from "../lib/request.js";
import {
  authenticate,
  currentUser,
  requireRole,
} from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import {
  changeUserRole,
  getUser,
  getManagerDetail,
  listManagers,
  listUsers,
  setUserActive,
} from "../services/admin.service.js";
import { listBookings } from "../services/booking.service.js";
import {
  getPackageDetail,
  listPackages,
  updatePackage,
} from "../services/package.service.js";
import { getPaymentDetail, listPayments } from "../services/payment.service.js";
import {
  adminUserListQuerySchema,
  changeRoleSchema,
  changeUserStatusSchema,
} from "../validators/admin.js";
import { listBookingsQuerySchema } from "../validators/booking.js";
import {
  listPackagesQuerySchema,
  updatePackageSchema,
} from "../validators/package.js";
import { listPaymentsQuerySchema } from "../validators/payment.js";

export const adminRouter = Router();

adminRouter.use(authenticate, requireRole("admin"));

adminRouter.get(
  "/users",
  asyncHandler(async (req, res) => {
    const query = parseInput(adminUserListQuerySchema, req.query);
    const result = await listUsers({
      page: query.page,
      limit: query.limit,
      search: query.search,
      role: query.role,
      isActive: query.isActive,
    });
    sendList(res, result.data, result.pagination);
  })
);

adminRouter.get(
  "/users/:id",
  asyncHandler(async (req, res) => {
    sendData(res, await getUser(param(req, "id")));
  })
);

adminRouter.patch(
  "/users/:id/role",
  asyncHandler(async (req, res) => {
    const input = parseInput(changeRoleSchema, req.body);
    const updated = await changeUserRole(
      currentUser(req),
      param(req, "id"),
      input.role
    );
    sendData(res, updated);
  })
);

adminRouter.patch(
  "/users/:id/status",
  asyncHandler(async (req, res) => {
    const input = parseInput(changeUserStatusSchema, req.body);
    const updated = await setUserActive(
      currentUser(req),
      param(req, "id"),
      input.isActive
    );
    sendData(res, updated);
  })
);

adminRouter.get(
  "/managers",
  asyncHandler(async (req, res) => {
    const query = parseInput(adminUserListQuerySchema, req.query);
    const result = await listManagers({
      page: query.page,
      limit: query.limit,
      search: query.search,
      isActive: query.isActive,
    });
    sendList(res, result.data, result.pagination);
  })
);

adminRouter.get(
  "/managers/:id",
  asyncHandler(async (req, res) => {
    sendData(res, await getManagerDetail(currentUser(req), param(req, "id")));
  })
);

/** Admin package moderation: includes hidden and archived packages. */
adminRouter.get(
  "/packages",
  asyncHandler(async (req, res) => {
    const query = parseInput(listPackagesQuerySchema, req.query);
    const result = await listPackages(
      { ...query, includeHidden: true },
      currentUser(req)
    );
    sendList(res, result.data, result.pagination);
  })
);

adminRouter.get(
  "/packages/:id",
  asyncHandler(async (req, res) => {
    sendData(res, await getPackageDetail(param(req, "id"), currentUser(req)));
  })
);

adminRouter.patch(
  "/packages/:id",
  asyncHandler(async (req, res) => {
    const input = parseInput(updatePackageSchema, req.body);
    const updated = await updatePackage(
      param(req, "id"),
      currentUser(req),
      input
    );
    sendData(res, updated);
  })
);

adminRouter.get(
  "/bookings",
  asyncHandler(async (req, res) => {
    const query = parseInput(listBookingsQuerySchema, req.query);
    const result = await listBookings(currentUser(req), query);
    sendList(res, result.data, result.pagination);
  })
);

/** Completed bookings where the customer has not yet paid. */
adminRouter.get(
  "/awaiting-payments",
  asyncHandler(async (req, res) => {
    const query = parseInput(listBookingsQuerySchema, req.query);
    const result = await listBookings(
      currentUser(req),
      { ...query, awaitingPayment: true }
    );
    sendList(res, result.data, result.pagination);
  })
);

adminRouter.get(
  "/transactions",
  asyncHandler(async (req, res) => {
    const query = parseInput(listPaymentsQuerySchema, req.query);
    const result = await listPayments(currentUser(req), query);
    sendList(res, result.data, result.pagination);
  })
);

adminRouter.get(
  "/transactions/:id",
  asyncHandler(async (req, res) => {
    sendData(res, await getPaymentDetail(param(req, "id"), currentUser(req)));
  })
);
