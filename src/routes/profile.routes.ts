import { Router } from "express";
import { asyncHandler, sendData } from "../lib/http.js";
import { authenticate, currentUser } from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import { getProfile, updateProfile } from "../services/profile.service.js";
import { updateProfileSchema } from "../validators/profile.js";

export const profileRouter = Router();

profileRouter.use(authenticate);

profileRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const profile = await getProfile(currentUser(req));
    sendData(res, profile);
  })
);

profileRouter.patch(
  "/",
  asyncHandler(async (req, res) => {
    const input = parseInput(updateProfileSchema, req.body);
    const updated = await updateProfile(currentUser(req), input);
    sendData(res, updated);
  })
);
