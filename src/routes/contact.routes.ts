import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { asyncHandler, sendData } from "../lib/http.js";
import { parseInput } from "../middleware/validate.js";
import { createContactInquiry } from "../services/contact.service.js";
import { contactInquirySchema } from "../validators/contact.js";

export const contactRouter = Router();

const contactLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      success: false,
      error: {
        message: "Too many messages were submitted. Please wait and try again.",
        code: "RATE_LIMITED",
      },
    });
  },
});

contactRouter.post(
  "/",
  contactLimiter,
  asyncHandler(async (req, res) => {
    const input = parseInput(contactInquirySchema, req.body);
    const created = await createContactInquiry(input);
    sendData(res, created, 201);
  })
);
