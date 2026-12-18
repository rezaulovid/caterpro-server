import { Router } from "express";
import { asyncHandler, sendData, sendList } from "../lib/http.js";
import { param } from "../lib/request.js";
import {
  authenticate,
  optionalAuthenticate,
  requireRole,
} from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import {
  createCategory,
  deleteCategory,
  listCategories,
  updateCategory,
} from "../services/category.service.js";
import {
  createCategorySchema,
  listCategoriesQuerySchema,
  updateCategorySchema,
} from "../validators/category.js";

export const categoryRouter = Router();

categoryRouter.get(
  "/",
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const query = parseInput(listCategoriesQuerySchema, req.query);
    // Inactive categories are visible only to admins.
    const includeInactive =
      query.includeInactive === true && req.user?.role === "admin";
    const data = await listCategories(includeInactive);
    sendData(res, data);
  })
);

categoryRouter.post(
  "/",
  authenticate,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const input = parseInput(createCategorySchema, req.body);
    const created = await createCategory(input);
    sendData(res, created, 201);
  })
);

categoryRouter.patch(
  "/:id",
  authenticate,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const input = parseInput(updateCategorySchema, req.body);
    const updated = await updateCategory(param(req, "id"), input);
    sendData(res, updated);
  })
);

categoryRouter.delete(
  "/:id",
  authenticate,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const result = await deleteCategory(param(req, "id"));
    sendData(res, result);
  })
);
