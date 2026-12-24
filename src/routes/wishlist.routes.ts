import { Router } from "express";
import { z } from "zod";
import { asyncHandler, sendData } from "../lib/http.js";
import { authenticate, currentUser, requireRole } from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import {
  addToWishlist,
  listWishlist,
  removeFromWishlist,
} from "../services/wishlist.service.js";
import { objectIdSchema } from "../validators/common.js";

export const wishlistRouter = Router();

wishlistRouter.use(authenticate, requireRole("customer"));

const wishlistBodySchema = z.object({ packageId: objectIdSchema });

wishlistRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const result = await listWishlist(currentUser(req));
    sendData(res, result.data, 200, { packageIds: result.packageIds });
  })
);

wishlistRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const input = parseInput(wishlistBodySchema, req.body);
    const result = await addToWishlist(currentUser(req), input.packageId);
    sendData(res, result, 201);
  })
);

wishlistRouter.delete(
  "/:packageId",
  asyncHandler(async (req, res) => {
    const input = parseInput(
      z.object({ packageId: objectIdSchema }),
      { packageId: req.params.packageId }
    );
    const result = await removeFromWishlist(currentUser(req), input.packageId);
    sendData(res, result);
  })
);
