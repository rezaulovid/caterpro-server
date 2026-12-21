import { Router } from "express";
import { env } from "../config/env.js";
import { asyncHandler, sendData, sendList } from "../lib/http.js";
import { asRecord, param } from "../lib/request.js";
import {
  authenticate,
  currentUser,
  requireRole,
} from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import {
  handleIpn,
  handlePaymentCallback,
  getPaymentDetail,
  initiatePayment,
  listPayments,
  type PaymentCallbackKind,
} from "../services/payment.service.js";
import {
  initiatePaymentSchema,
  listPaymentsQuerySchema,
} from "../validators/payment.js";

export const paymentRouter = Router();

paymentRouter.post(
  "/initiate",
  authenticate,
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const input = parseInput(initiatePaymentSchema, req.body);
    const result = await initiatePayment(currentUser(req), input.bookingId);
    sendData(res, result, 201);
  })
);

paymentRouter.get(
  "/",
  authenticate,
  asyncHandler(async (req, res) => {
    const query = parseInput(listPaymentsQuerySchema, req.query);
    const result = await listPayments(currentUser(req), query);
    sendList(res, result.data, result.pagination);
  })
);

paymentRouter.get(
  "/:id",
  authenticate,
  asyncHandler(async (req, res) => {
    const detail = await getPaymentDetail(param(req, "id"), currentUser(req));
    sendData(res, detail);
  })
);

/**
 * SSLCommerz IPN endpoint. No user session is involved; trust comes only
 * from the signed notification and server-side validation against the gateway.
 */
paymentRouter.post(
  "/ipn",
  asyncHandler(async (req, res) => {
    const payload = asRecord(req.body);

    try {
      const result = await handleIpn(payload);
      console.info(
        `[payments] IPN ${result.processed ? "processed" : "ignored"}: ${result.reason}`
      );
      res
        .status(200)
        .type("text/plain")
        .send(result.processed ? "VALID" : "FAIL");
    } catch (error) {
      console.error("[payments] IPN handling error:", error);
      res.status(500).type("text/plain").send("FAIL");
    }
  })
);

function registerCallback(kind: PaymentCallbackKind): void {
  paymentRouter.all(
    `/callback/${kind}`,
    asyncHandler(async (req, res) => {
      const payload = { ...asRecord(req.query), ...asRecord(req.body) };

      try {
        const target = await handlePaymentCallback(kind, payload);
        res.redirect(302, target);
      } catch (error) {
        console.error(`[payments] ${kind} callback error:`, error);
        res.redirect(302, env.payment.failUrl);
      }
    })
  );
}

registerCallback("success");
registerCallback("fail");
registerCallback("cancel");
