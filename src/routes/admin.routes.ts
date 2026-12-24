import { Router } from "express";
import { ApiError, asyncHandler, sendData, sendList } from "../lib/http.js";
import { param } from "../lib/request.js";
import {
  authenticate,
  currentUser,
  requireRole,
} from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import {
  changeUserRole,
  getManagerDetail,
  getUser,
  listManagers,
  listUsers,
  setManagerApproval,
  setUserActive,
} from "../services/admin.service.js";
import {
  getAdminAnalytics,
  getAdminOverview,
  getAdminTransactionSummary,
} from "../services/analytics.service.js";
import {
  createBookingIssue,
  getBookingDetail,
  listBookings,
  updateBookingIssue,
} from "../services/booking.service.js";
import {
  createCategory,
  deleteCategory,
  listCategories,
  updateCategory,
} from "../services/category.service.js";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../services/notification.service.js";
import {
  deletePackage,
  getPackageDetail,
  listPackages,
  updatePackage,
} from "../services/package.service.js";
import {
  getAdminPaymentDetail,
  listPayments,
  requestPaymentRefund,
} from "../services/payment.service.js";
import { getProfile, updateProfile } from "../services/profile.service.js";
import {
  adminUserListQuerySchema,
  analyticsRangeQuerySchema,
  changeRoleSchema,
  changeUserStatusSchema,
  managerApproveAliasSchema,
  managerApprovalSchema,
  managerListQuerySchema,
  notificationListQuerySchema,
  packageVisibilitySchema,
  updateBookingIssueSchema,
} from "../validators/admin.js";
import {
  createBookingIssueSchema,
  listBookingsQuerySchema,
} from "../validators/booking.js";
import {
  createCategorySchema,
  updateCategorySchema,
} from "../validators/category.js";
import {
  listPackagesQuerySchema,
  updatePackageSchema,
} from "../validators/package.js";
import {
  listPaymentsQuerySchema,
  refundPaymentSchema,
} from "../validators/payment.js";
import { updateProfileSchema } from "../validators/profile.js";

export const adminRouter = Router();

// Every admin endpoint requires a valid BetterAuth JWT and the `admin` role.
adminRouter.use(authenticate, requireRole("admin"));

/* -------------------------------------------------------------------------- */
/* Dashboard overview & analytics                                             */
/* -------------------------------------------------------------------------- */

adminRouter.get(
  "/overview",
  asyncHandler(async (req, res) => {
    const query = parseInput(analyticsRangeQuerySchema, req.query);
    sendData(res, await getAdminOverview(currentUser(req), query.months));
  })
);

adminRouter.get(
  "/analytics",
  asyncHandler(async (req, res) => {
    const query = parseInput(analyticsRangeQuerySchema, req.query);
    sendData(res, await getAdminAnalytics(currentUser(req), query.months));
  })
);

/* -------------------------------------------------------------------------- */
/* Users & customers                                                          */
/* -------------------------------------------------------------------------- */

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

/** Customer directory aliases (same secure handlers as `/users`). */
adminRouter.get(
  "/customers",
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
  "/customers/:id",
  asyncHandler(async (req, res) => {
    sendData(res, await getUser(param(req, "id")));
  })
);

adminRouter.patch(
  "/customers/:id/role",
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
  "/customers/:id/status",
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

/* -------------------------------------------------------------------------- */
/* Catering managers                                                          */
/* -------------------------------------------------------------------------- */

adminRouter.get(
  "/managers",
  asyncHandler(async (req, res) => {
    const query = parseInput(managerListQuerySchema, req.query);
    const result = await listManagers({
      page: query.page,
      limit: query.limit,
      search: query.search,
      isActive: query.isActive,
      approvalStatus: query.approvalStatus,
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

adminRouter.patch(
  "/managers/:id/approval",
  asyncHandler(async (req, res) => {
    const input = parseInput(managerApprovalSchema, req.body);
    const updated = await setManagerApproval(
      currentUser(req),
      param(req, "id"),
      input.status
    );
    sendData(res, updated);
  })
);

/** Convenience alias: `{ approved: true | false }`. */
adminRouter.patch(
  "/managers/:id/approve",
  asyncHandler(async (req, res) => {
    const input = parseInput(managerApproveAliasSchema, req.body);
    const updated = await setManagerApproval(
      currentUser(req),
      param(req, "id"),
      input.approved ? "approved" : "rejected"
    );
    sendData(res, updated);
  })
);

adminRouter.patch(
  "/managers/:id/status",
  asyncHandler(async (req, res) => {
    const input = parseInput(changeUserStatusSchema, req.body);
    const target = await getUser(param(req, "id"));
    if (target.role !== "manager") {
      throw ApiError.notFound("Catering manager not found.");
    }
    const updated = await setUserActive(
      currentUser(req),
      param(req, "id"),
      input.isActive
    );
    sendData(res, updated);
  })
);

/* -------------------------------------------------------------------------- */
/* Packages (moderation)                                                      */
/* -------------------------------------------------------------------------- */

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

adminRouter.patch(
  "/packages/:id/visibility",
  asyncHandler(async (req, res) => {
    const input = parseInput(packageVisibilitySchema, req.body);
    const updated = await updatePackage(
      param(req, "id"),
      currentUser(req),
      input
    );
    sendData(res, updated);
  })
);

/** Deletes a never-booked package or archives one that has booking history. */
adminRouter.delete(
  "/packages/:id",
  asyncHandler(async (req, res) => {
    const result = await deletePackage(param(req, "id"), currentUser(req));
    sendData(res, result);
  })
);

/* -------------------------------------------------------------------------- */
/* Categories                                                                 */
/* -------------------------------------------------------------------------- */

adminRouter.get(
  "/categories",
  asyncHandler(async (_req, res) => {
    sendData(res, await listCategories(true));
  })
);

adminRouter.post(
  "/categories",
  asyncHandler(async (req, res) => {
    const input = parseInput(createCategorySchema, req.body);
    sendData(res, await createCategory(input), 201);
  })
);

adminRouter.patch(
  "/categories/:id",
  asyncHandler(async (req, res) => {
    const input = parseInput(updateCategorySchema, req.body);
    sendData(res, await updateCategory(param(req, "id"), input));
  })
);

adminRouter.delete(
  "/categories/:id",
  asyncHandler(async (req, res) => {
    sendData(res, await deleteCategory(param(req, "id")));
  })
);

/* -------------------------------------------------------------------------- */
/* Bookings (monitoring)                                                      */
/* -------------------------------------------------------------------------- */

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
    const result = await listBookings(currentUser(req), {
      ...query,
      awaitingPayment: "true",
    });
    sendList(res, result.data, result.pagination);
  })
);

adminRouter.get(
  "/bookings/:id",
  asyncHandler(async (req, res) => {
    sendData(
      res,
      await getBookingDetail(param(req, "id"), currentUser(req))
    );
  })
);

adminRouter.post(
  "/bookings/:id/issues",
  asyncHandler(async (req, res) => {
    const input = parseInput(createBookingIssueSchema, req.body);
    sendData(
      res,
      await createBookingIssue(currentUser(req), param(req, "id"), input),
      201
    );
  })
);

adminRouter.patch(
  "/bookings/:id/issues/:issueId",
  asyncHandler(async (req, res) => {
    const input = parseInput(updateBookingIssueSchema, req.body);
    sendData(
      res,
      await updateBookingIssue(
        currentUser(req),
        param(req, "id"),
        param(req, "issueId"),
        input
      )
    );
  })
);

/* -------------------------------------------------------------------------- */
/* Transactions                                                               */
/* -------------------------------------------------------------------------- */

adminRouter.get(
  "/transactions/summary",
  asyncHandler(async (_req, res) => {
    sendData(res, await getAdminTransactionSummary());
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
    sendData(
      res,
      await getAdminPaymentDetail(param(req, "id"), currentUser(req))
    );
  })
);

adminRouter.post(
  "/transactions/:id/refund",
  asyncHandler(async (req, res) => {
    const input = parseInput(refundPaymentSchema, req.body);
    sendData(
      res,
      await requestPaymentRefund(
        currentUser(req),
        param(req, "id"),
        input
      ),
      202
    );
  })
);

/* -------------------------------------------------------------------------- */
/* Notifications (admin's own)                                                */
/* -------------------------------------------------------------------------- */

adminRouter.get(
  "/notifications",
  asyncHandler(async (req, res) => {
    const query = parseInput(notificationListQuerySchema, req.query);
    const result = await listNotifications(currentUser(req).id, query);

    res.status(200).json({
      success: true,
      data: result.data,
      unreadCount: result.unreadCount,
      pagination: result.pagination,
    });
  })
);

adminRouter.patch(
  "/notifications/read-all",
  asyncHandler(async (req, res) => {
    sendData(res, await markAllNotificationsRead(currentUser(req).id));
  })
);

adminRouter.patch(
  "/notifications/:id/read",
  asyncHandler(async (req, res) => {
    sendData(
      res,
      await markNotificationRead(param(req, "id"), currentUser(req).id)
    );
  })
);

/* -------------------------------------------------------------------------- */
/* Profile (admin's own; role changes go through `/users/:id/role`)           */
/* -------------------------------------------------------------------------- */

adminRouter.get(
  "/profile",
  asyncHandler(async (req, res) => {
    sendData(res, await getProfile(currentUser(req)));
  })
);

adminRouter.patch(
  "/profile",
  asyncHandler(async (req, res) => {
    const input = parseInput(updateProfileSchema, req.body);
    sendData(res, await updateProfile(currentUser(req), input));
  })
);
