import { Router } from "express";
import { z } from "zod";
import { asyncHandler, sendData, sendList } from "../lib/http.js";
import { param } from "../lib/request.js";
import {
  authenticate,
  optionalAuthenticate,
  requireRole,
  currentUser,
} from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import { listReviews, listManagerReviews } from "../services/review.service.js";
import { listManagerPackages } from "../services/package.service.js";
import { paginationQuerySchema } from "../validators/common.js";

export const managerRouter = Router();

managerRouter.use(authenticate, requireRole("manager"));

const listQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
});

/** List the authenticated manager's own packages, including hidden ones. */
managerRouter.get(
  "/packages",
  asyncHandler(async (req, res) => {
    const query = parseInput(listQuerySchema, req.query);
    const result = await listManagerPackages(currentUser(req).id, query);
    sendList(res, result.data, result.pagination);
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
