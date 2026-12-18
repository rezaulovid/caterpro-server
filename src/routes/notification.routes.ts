import { Router } from "express";
import { asyncHandler, sendData } from "../lib/http.js";
import { param } from "../lib/request.js";
import { authenticate, currentUser } from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../services/notification.service.js";
import { paginationQuerySchema } from "../validators/common.js";

export const notificationRouter = Router();

notificationRouter.use(authenticate);

notificationRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const query = parseInput(paginationQuerySchema, req.query);
    const result = await listNotifications(currentUser(req).id, query);

    res.status(200).json({
      success: true,
      data: result.data,
      unreadCount: result.unreadCount,
      pagination: result.pagination,
    });
  })
);

notificationRouter.patch(
  "/read-all",
  asyncHandler(async (req, res) => {
    const result = await markAllNotificationsRead(currentUser(req).id);
    sendData(res, result);
  })
);

notificationRouter.patch(
  "/:id/read",
  asyncHandler(async (req, res) => {
    const updated = await markNotificationRead(
      param(req, "id"),
      currentUser(req).id
    );
    sendData(res, updated);
  })
);
