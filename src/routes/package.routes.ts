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
  createPackage,
  deletePackage,
  getPackageDetail,
  listPackages,
  updatePackage,
} from "../services/package.service.js";
import {
  createPackageSchema,
  listPackagesQuerySchema,
  updatePackageSchema,
} from "../validators/package.js";

export const packageRouter = Router();

/** Public catalogue: backend-driven search, filtering, sorting, pagination. */
packageRouter.get(
  "/",
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const query = parseInput(listPackagesQuerySchema, req.query);
    const result = await listPackages(query, req.user);
    sendList(res, result.data, result.pagination);
  })
);

packageRouter.get(
  "/:id",
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const detail = await getPackageDetail(param(req, "id"), req.user);
    sendData(res, detail);
  })
);

packageRouter.post(
  "/",
  authenticate,
  requireRole("manager"),
  asyncHandler(async (req, res) => {
    const input = parseInput(createPackageSchema, req.body);
    const created = await createPackage(currentUser(req), input);
    sendData(res, created, 201);
  })
);

packageRouter.patch(
  "/:id",
  authenticate,
  requireRole("manager", "admin"),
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

packageRouter.delete(
  "/:id",
  authenticate,
  requireRole("manager", "admin"),
  asyncHandler(async (req, res) => {
    const result = await deletePackage(param(req, "id"), currentUser(req));
    sendData(res, result);
  })
);
