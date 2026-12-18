import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { asyncHandler, sendData } from "../lib/http.js";
import { parseInput } from "../middleware/validate.js";
import { askAssistant } from "../services/assistant.service.js";
import { assistantChatSchema } from "../validators/admin.js";

export const assistantRouter = Router();

const assistantLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      success: false,
      error: {
        message:
          "You've sent several messages quickly. Please wait a moment before asking again.",
        code: "RATE_LIMITED",
      },
    });
  },
});

/**
 * Public conversational endpoint: guests can ask about packages, menus and
 * how CaterPro works. Recommendations are grounded in live catalogue data.
 */
assistantRouter.post(
  "/chat",
  assistantLimiter,
  asyncHandler(async (req, res) => {
    const input = parseInput(assistantChatSchema, req.body);
    const result = await askAssistant(input.messages);
    sendData(res, result);
  })
);
