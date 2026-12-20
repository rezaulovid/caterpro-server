import { Router } from "express";
import { asyncHandler, sendData, sendList } from "../lib/http.js";
import { param } from "../lib/request.js";
import {
  authenticate,
  optionalAuthenticate,
  requireRole,
  currentUser,
} from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import {
  createReview,
  listMyReviews,
  listReviews,
  moderateReview,
} from "../services/review.service.js";
import { listReviewsQuerySchema } from "../validators/category.js";
import {
  createReviewSchema,
  updateReviewApprovalSchema,
} from "../validators/booking.js";

export const reviewRouter = Router();

/**
 * Public reviews. Only approved reviews are public; admins may pass another
 * status to power moderation views.
 */
reviewRouter.get(
  "/",
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const query = parseInput(listReviewsQuerySchema, req.query);
    const isAdmin = req.user?.role === "admin";
    const status = isAdmin ? query.status : "approved";

    const result = await listReviews({ ...query, status });
    sendList(res, result.data, result.pagination);
  })
);

reviewRouter.get(
  "/mine",
  authenticate,
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const data = await listMyReviews(currentUser(req).id);
    sendData(res, data);
  })
);

reviewRouter.post(
  "/",
  authenticate,
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const input = parseInput(createReviewSchema, req.body);
    const created = await createReview(currentUser(req), input);
    sendData(res, created, 201);
  })
);

reviewRouter.patch(
  "/:id/approval",
  authenticate,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const input = parseInput(updateReviewApprovalSchema, req.body);
    const updated = await moderateReview(param(req, "id"), input.status);
    sendData(res, updated);
  })
);
