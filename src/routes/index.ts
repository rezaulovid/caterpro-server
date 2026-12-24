import { Router } from "express";
import { adminRouter } from "./admin.routes.js";
import { analyticsRouter } from "./analytics.routes.js";
import { assistantRouter } from "./assistant.routes.js";
import { bookingRouter } from "./booking.routes.js";
import { categoryRouter } from "./category.routes.js";
import { contactRouter } from "./contact.routes.js";
import { healthRouter } from "./health.routes.js";
import { managerRouter } from "./manager.routes.js";
import { notificationRouter } from "./notification.routes.js";
import { packageRouter } from "./package.routes.js";
import { paymentRouter } from "./payment.routes.js";
import { profileRouter } from "./profile.routes.js";
import { reviewRouter } from "./review.routes.js";
import { wishlistRouter } from "./wishlist.routes.js";

/** Mounts every API module under `/api`. */
export const apiRouter = Router();

apiRouter.use("/health", healthRouter);
apiRouter.use("/categories", categoryRouter);
apiRouter.use("/contact", contactRouter);
apiRouter.use("/packages", packageRouter);
apiRouter.use("/reviews", reviewRouter);
apiRouter.use("/wishlist", wishlistRouter);
apiRouter.use("/bookings", bookingRouter);
apiRouter.use("/payments", paymentRouter);
apiRouter.use("/notifications", notificationRouter);
apiRouter.use("/profile", profileRouter);
apiRouter.use("/manager", managerRouter);
apiRouter.use("/admin", adminRouter);
apiRouter.use("/analytics", analyticsRouter);
apiRouter.use("/assistant", assistantRouter);
