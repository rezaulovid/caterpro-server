import { Router } from "express";
import { asyncHandler, sendData, sendList } from "../lib/http.js";
import { param } from "../lib/request.js";
import {
  authenticate,
  currentUser,
  requireRole,
} from "../middleware/auth.js";
import { parseInput } from "../middleware/validate.js";
import {
  cancelBooking,
  createBooking,
  decideBooking,
  generateBookingPdf,
  getBookingDetail,
  listBookings,
  reportBookingIssue,
  updateEventStatus,
} from "../services/booking.service.js";
import {
  bookingDecisionSchema,
  cancelBookingSchema,
  createBookingIssueSchema,
  createBookingSchema,
  listBookingsQuerySchema,
  updateBookingStatusSchema,
} from "../validators/booking.js";

export const bookingRouter = Router();

bookingRouter.use(authenticate);

bookingRouter.post(
  "/",
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const input = parseInput(createBookingSchema, req.body);
    const created = await createBooking(currentUser(req), input);
    sendData(res, created, 201);
  })
);

/** Role-aware listing: customers see their own, managers their own, admins all. */
bookingRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const query = parseInput(listBookingsQuerySchema, req.query);
    const result = await listBookings(currentUser(req), query);
    sendList(res, result.data, result.pagination);
  })
);

/** Customer-only official PDF confirmation generated from stored booking data. */
bookingRouter.get(
  "/:id/pdf",
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const pdf = await generateBookingPdf(param(req, "id"), currentUser(req));
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${pdf.filename}"`
    );
    res.setHeader("Cache-Control", "no-store");
    res.send(pdf.buffer);
  })
);

bookingRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const detail = await getBookingDetail(param(req, "id"), currentUser(req));
    sendData(res, detail);
  })
);

bookingRouter.post(
  "/:id/issues",
  requireRole("customer", "manager"),
  asyncHandler(async (req, res) => {
    const input = parseInput(createBookingIssueSchema, req.body);
    const booking = await reportBookingIssue(
      currentUser(req),
      param(req, "id"),
      input
    );
    sendData(res, booking, 201);
  })
);

/** Customers can cancel only while a request is still Pending. */
bookingRouter.patch(
  "/:id/cancel",
  requireRole("customer", "admin"),
  asyncHandler(async (req, res) => {
    const input = parseInput(cancelBookingSchema, req.body ?? {});
    const updated = await cancelBooking(
      param(req, "id"),
      currentUser(req),
      input.reason
    );
    sendData(res, updated);
  })
);

/** Managers accept or reject Pending requests. No price changes possible. */
bookingRouter.patch(
  "/:id/decision",
  requireRole("manager", "admin"),
  asyncHandler(async (req, res) => {
    const input = parseInput(bookingDecisionSchema, req.body);
    const updated = await decideBooking(
      param(req, "id"),
      currentUser(req),
      input.action,
      input.reason
    );
    sendData(res, updated);
  })
);

/** Managers progress events: Confirmed → Preparation → In Progress → Completed. */
bookingRouter.patch(
  "/:id/status",
  requireRole("manager", "admin"),
  asyncHandler(async (req, res) => {
    const input = parseInput(updateBookingStatusSchema, req.body);
    const updated = await updateEventStatus(
      param(req, "id"),
      currentUser(req),
      input.status
    );
    sendData(res, updated);
  })
);
