import type { Filter } from "mongodb";
import { bookings, packages, transactions, users } from "../db/collections.js";
import { normalizeRole, ROLE_STORAGE_VALUES } from "../lib/roles.js";
import type {
  AuthUser,
  BookingDocument,
  TransactionDocument,
  UserDocument,
} from "../types/models.js";
import { listBookings, type PublicBooking } from "./booking.service.js";
import { listManagers, type AdminManager } from "./admin.service.js";

interface BookingSummaryRow {
  _id: null;
  totalBookings: number;
  pendingRequests: number;
  confirmedBookings: number;
  completedEvents: number;
  cancelledBookings: number;
  rejectedBookings: number;
  totalPaidAmount: number;
}

export interface BookingSummary {
  totalBookings: number;
  pendingRequests: number;
  confirmedBookings: number;
  completedEvents: number;
  cancelledBookings: number;
  rejectedBookings: number;
  totalPaidAmount: number;
}

const EMPTY_SUMMARY: BookingSummary = {
  totalBookings: 0,
  pendingRequests: 0,
  confirmedBookings: 0,
  completedEvents: 0,
  cancelledBookings: 0,
  rejectedBookings: 0,
  totalPaidAmount: 0,
};

function bookingSummaryPipeline(match: Filter<BookingDocument>) {
  return [
    { $match: match },
    {
      $group: {
        _id: null,
        totalBookings: { $sum: 1 },
        pendingRequests: {
          $sum: { $cond: [{ $eq: ["$status", "Pending"] }, 1, 0] },
        },
        confirmedBookings: {
          $sum: {
            $cond: [
              {
                $in: [
                  "$status",
                  ["Confirmed", "Preparation", "In Progress"],
                ],
              },
              1,
              0,
            ],
          },
        },
        completedEvents: {
          $sum: { $cond: [{ $eq: ["$status", "Completed"] }, 1, 0] },
        },
        cancelledBookings: {
          $sum: { $cond: [{ $eq: ["$status", "Cancelled"] }, 1, 0] },
        },
        rejectedBookings: {
          $sum: { $cond: [{ $eq: ["$status", "Rejected"] }, 1, 0] },
        },
        totalPaidAmount: {
          $sum: {
            $cond: [{ $eq: ["$paymentStatus", "Paid"] }, "$totalAmount", 0],
          },
        },
      },
    },
  ];
}

async function getBookingSummary(
  match: Filter<BookingDocument>
): Promise<BookingSummary> {
  const [row] = await bookings()
    .aggregate<BookingSummaryRow>(bookingSummaryPipeline(match))
    .toArray();

  if (!row) return { ...EMPTY_SUMMARY };

  const { _id: _ignored, ...summary } = row;
  return summary;
}

interface AwaitingPaymentRow {
  _id: null;
  count: number;
  amount: number;
}

export interface AwaitingPaymentSummary {
  count: number;
  amount: number;
}

async function getAwaitingPayment(
  match: Filter<BookingDocument>
): Promise<AwaitingPaymentSummary> {
  const [row] = await bookings()
    .aggregate<AwaitingPaymentRow>([
      {
        $match: {
          ...match,
          status: "Completed",
          paymentStatus: { $ne: "Paid" },
        },
      },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          amount: { $sum: "$totalAmount" },
        },
      },
    ])
    .toArray();

  return {
    count: row?.count ?? 0,
    amount: round2(row?.amount ?? 0),
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

interface PaidStatsRow {
  _id: null;
  revenue: number;
  transactions: number;
}

async function getPaidTransactionStats(
  match: Filter<TransactionDocument>
): Promise<{ revenue: number; transactions: number }> {
  const [row] = await transactions()
    .aggregate<PaidStatsRow>([
      { $match: { ...match, status: "Paid" } },
      {
        $group: {
          _id: null,
          revenue: { $sum: "$amount" },
          transactions: { $sum: 1 },
        },
      },
    ])
    .toArray();

  return {
    revenue: round2(row?.revenue ?? 0),
    transactions: row?.transactions ?? 0,
  };
}

function clampMonths(months: number, max = 24): number {
  const value = Number.isFinite(months) ? Math.trunc(months) : 12;
  return Math.min(Math.max(value, 1), max);
}

/** UTC month keys (oldest first) and the first instant of the window. */
function monthWindow(months: number): {
  safeMonths: number;
  start: Date;
  keys: string[];
} {
  const safeMonths = clampMonths(months);
  const now = new Date();
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (safeMonths - 1), 1)
  );
  const keys: string[] = [];

  for (let index = 0; index < safeMonths; index += 1) {
    const date = new Date(
      Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index, 1)
    );
    keys.push(
      `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`
    );
  }

  return { safeMonths, start, keys };
}

interface MonthlyRevenueRow {
  _id: string;
  revenue: number;
  transactions: number;
}

export interface MonthlyRevenuePoint {
  month: string;
  revenue: number;
  transactions: number;
}

/** Monthly received revenue from verified paid transactions. */
export async function getMonthlyRevenue(
  match: Filter<TransactionDocument>,
  months = 12
): Promise<MonthlyRevenuePoint[]> {
  const { start, keys } = monthWindow(months);

  const rows = await transactions()
    .aggregate<MonthlyRevenueRow>([
      {
        $set: {
          effectivePaidAt: { $ifNull: ["$paidAt", "$createdAt"] },
        },
      },
      {
        $match: {
          ...match,
          status: "Paid",
          effectivePaidAt: { $gte: start },
        },
      },
      {
        $group: {
          _id: {
            $dateToString: {
              format: "%Y-%m",
              date: "$effectivePaidAt",
            },
          },
          revenue: { $sum: "$amount" },
          transactions: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ])
    .toArray();

  const rowMap = new Map(rows.map((row) => [row._id, row]));

  return keys.map((month) => {
    const row = rowMap.get(month);
    return {
      month,
      revenue: round2(row?.revenue ?? 0),
      transactions: row?.transactions ?? 0,
    };
  });
}

interface CountRow {
  _id: string;
  count: number;
}

export interface MonthlyCountPoint {
  month: string;
  count: number;
}

function bucketMonthlyCounts(
  keys: readonly string[],
  rows: readonly CountRow[]
): MonthlyCountPoint[] {
  const rowMap = new Map(rows.map((row) => [row._id, row.count]));
  return keys.map((month) => ({ month, count: rowMap.get(month) ?? 0 }));
}

/** New bookings created per month. */
export async function getMonthlyBookings(
  match: Filter<BookingDocument>,
  months = 12
): Promise<MonthlyCountPoint[]> {
  const { keys, start } = monthWindow(months);

  const rows = await bookings()
    .aggregate<CountRow>([
      { $match: { ...match, createdAt: { $gte: start } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
          count: { $sum: 1 },
        },
      },
    ])
    .toArray();

  return bucketMonthlyCounts(keys, rows);
}

async function getMonthlyNewUsers(
  role: "customer" | "manager",
  months = 12
): Promise<MonthlyCountPoint[]> {
  const { keys, start } = monthWindow(months);

  const roleMatch: Filter<UserDocument> =
    role === "customer"
      ? {
          $or: [
            { role: { $in: [...ROLE_STORAGE_VALUES.customer] } },
            { role: { $exists: false } },
          ],
        }
      : { role: { $in: [...ROLE_STORAGE_VALUES[role]] } };

  const rows = await users()
    .aggregate<CountRow>([
      { $match: { $and: [roleMatch, { createdAt: { $gte: start } }] } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
          count: { $sum: 1 },
        },
      },
    ])
    .toArray();

  return bucketMonthlyCounts(keys, rows);
}

async function getMonthlyNewPackages(
  months = 12
): Promise<MonthlyCountPoint[]> {
  const { keys, start } = monthWindow(months);

  const rows = await packages()
    .aggregate<CountRow>([
      { $match: { status: { $ne: "archived" }, createdAt: { $gte: start } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
          count: { $sum: 1 },
        },
      },
    ])
    .toArray();

  return bucketMonthlyCounts(keys, rows);
}

/**
 * Completed events grouped by the moment they entered the `Completed` state.
 * Legacy documents without status history fall back to `updatedAt`/`createdAt`.
 */
async function getMonthlyCompletedEvents(
  match: Filter<BookingDocument>,
  months = 12
): Promise<MonthlyCountPoint[]> {
  const { keys, start } = monthWindow(months);

  const rows = await bookings()
    .aggregate<CountRow>([
      { $match: { ...match, status: "Completed" } },
      {
        $addFields: {
          completedAt: {
            $let: {
              vars: {
                completed: {
                  $filter: {
                    input: { $ifNull: ["$statusHistory", []] },
                    as: "entry",
                    cond: { $eq: ["$$entry.status", "Completed"] },
                  },
                },
              },
              in: {
                $ifNull: [
                  { $arrayElemAt: ["$$completed.changedAt", -1] },
                  { $ifNull: ["$updatedAt", "$createdAt"] },
                ],
              },
            },
          },
        },
      },
      { $match: { completedAt: { $gte: start } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$completedAt" } },
          count: { $sum: 1 },
        },
      },
    ])
    .toArray();

  return bucketMonthlyCounts(keys, rows);
}

export interface RevenueComparisonPoint {
  month: string;
  current: number;
  previous: number;
}

export interface MetricTrend {
  current: number;
  previous: number;
  /** `null` when there is no previous-period baseline to compare against. */
  changePercent: number | null;
}

export function percentChange(
  current: number,
  previous: number
): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function trendFromSeries(values: readonly number[]): MetricTrend {
  const current = values[values.length - 1] ?? 0;
  const previous = values.length > 1 ? (values[values.length - 2] ?? 0) : 0;
  return { current, previous, changePercent: percentChange(current, previous) };
}

async function getRevenueComparison(
  match: Filter<TransactionDocument>,
  months: number
): Promise<{
  current: MonthlyRevenuePoint[];
  comparison: RevenueComparisonPoint[];
  currentTotal: number;
  previousTotal: number;
}> {
  const safeMonths = clampMonths(months, 12);
  const doubled = await getMonthlyRevenue(match, safeMonths * 2);
  const previousPoints = doubled.slice(0, safeMonths);
  const currentPoints = doubled.slice(safeMonths);

  const comparison: RevenueComparisonPoint[] = currentPoints.map(
    (point, index) => ({
      month: point.month,
      current: point.revenue,
      previous: previousPoints[index]?.revenue ?? 0,
    })
  );

  return {
    current: currentPoints,
    comparison,
    currentTotal: round2(
      currentPoints.reduce((sum, point) => sum + point.revenue, 0)
    ),
    previousTotal: round2(
      previousPoints.reduce((sum, point) => sum + point.revenue, 0)
    ),
  };
}

interface StatusDistributionRow {
  _id: string;
  count: number;
}

export interface StatusDistributionPoint {
  status: string;
  count: number;
}

export async function getStatusDistribution(
  match: Filter<BookingDocument>
): Promise<StatusDistributionPoint[]> {
  const rows = await bookings()
    .aggregate<StatusDistributionRow>([
      { $match: match },
      { $group: { _id: "$status", count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
    ])
    .toArray();

  return rows.map((row) => ({ status: row._id, count: row.count }));
}

interface PopularPackageRow {
  _id: { packageId: string; name: string };
  image: string | null;
  category: string | null;
  bookings: number;
  revenue: number;
}

export interface PopularPackage {
  packageId: string;
  name: string;
  image: string | null;
  category: string;
  bookings: number;
  revenue: number;
}

export async function getPopularPackages(
  match: Filter<BookingDocument>,
  limit = 5
): Promise<PopularPackage[]> {
  const rows = await bookings()
    .aggregate<PopularPackageRow>([
      { $match: match },
      {
        $group: {
          _id: {
            packageId: "$packageSnapshot.packageId",
            name: "$packageSnapshot.name",
          },
          image: { $first: "$packageSnapshot.image" },
          category: { $first: "$packageSnapshot.categoryName" },
          bookings: { $sum: 1 },
          revenue: {
            $sum: {
              $cond: [{ $eq: ["$paymentStatus", "Paid"] }, "$totalAmount", 0],
            },
          },
        },
      },
      { $sort: { bookings: -1, revenue: -1, "_id.name": 1 } },
      { $limit: Math.min(Math.max(Math.trunc(limit), 1), 20) },
    ])
    .toArray();

  return rows.map((row) => ({
    packageId: row._id.packageId,
    name: row._id.name,
    image: row.image ?? null,
    category: row.category ?? "",
    bookings: row.bookings,
    revenue: round2(row.revenue),
  }));
}

interface ManagerBookingsRow {
  _id: string;
  managerName: string;
  totalBookings: number;
  confirmedBookings: number;
  completedEvents: number;
  revenue: number;
}

export interface ManagerBookingsStat {
  managerId: string;
  managerName: string;
  totalBookings: number;
  confirmedBookings: number;
  completedEvents: number;
  revenue: number;
}

export async function getBookingsPerManager(
  limit = 10,
  match: Filter<BookingDocument> = {}
): Promise<ManagerBookingsStat[]> {
  const rows = await bookings()
    .aggregate<ManagerBookingsRow>([
      { $match: match },
      {
        $group: {
          _id: "$managerId",
          managerName: { $first: "$managerName" },
          totalBookings: { $sum: 1 },
          confirmedBookings: {
            $sum: {
              $cond: [
                {
                  $in: [
                    "$status",
                    ["Confirmed", "Preparation", "In Progress"],
                  ],
                },
                1,
                0,
              ],
            },
          },
          completedEvents: {
            $sum: { $cond: [{ $eq: ["$status", "Completed"] }, 1, 0] },
          },
          revenue: {
            $sum: {
              $cond: [{ $eq: ["$paymentStatus", "Paid"] }, "$totalAmount", 0],
            },
          },
        },
      },
      { $sort: { totalBookings: -1, revenue: -1, _id: 1 } },
      { $limit: Math.min(Math.max(Math.trunc(limit), 1), 50) },
    ])
    .toArray();

  return rows.map((row) => ({
    managerId: row._id,
    managerName: row.managerName,
    totalBookings: row.totalBookings,
    confirmedBookings: row.confirmedBookings,
    completedEvents: row.completedEvents,
    revenue: round2(row.revenue),
  }));
}

interface TransactionStatusRow {
  _id: string;
  count: number;
  amount: number;
}

export interface TransactionStatusSummary {
  count: number;
  amount: number;
}

export interface TransactionSummary {
  totalTransactions: number;
  revenueReceived: number;
  successfulTransactions: number;
  successful: TransactionStatusSummary;
  pending: TransactionStatusSummary;
  failed: TransactionStatusSummary;
  refunded: TransactionStatusSummary;
}

export interface AdminTransactionSummary extends TransactionSummary {
  awaitingPayment: AwaitingPaymentSummary;
}

function summarizeTransactionRows(
  rows: readonly TransactionStatusRow[]
): TransactionSummary {
  const pick = (status: string): TransactionStatusSummary => {
    const row = rows.find((entry) => entry._id === status);
    return { count: row?.count ?? 0, amount: round2(row?.amount ?? 0) };
  };

  const successful = pick("Paid");

  return {
    totalTransactions: rows.reduce((sum, row) => sum + row.count, 0),
    revenueReceived: successful.amount,
    successfulTransactions: successful.count,
    successful,
    pending: pick("Pending"),
    failed: pick("Failed"),
    refunded: pick("Refunded"),
  };
}

async function loadTransactionStatusRows(
  match: Filter<TransactionDocument> = {}
): Promise<TransactionStatusRow[]> {
  return transactions()
    .aggregate<TransactionStatusRow>([
      { $match: match },
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
          amount: { $sum: "$amount" },
        },
      },
    ])
    .toArray();
}

/** Transaction counts/amounts by status plus awaiting payment for one manager. */
export async function getManagerTransactionSummary(
  managerId: string
): Promise<AdminTransactionSummary> {
  const [rows, awaitingPayment] = await Promise.all([
    loadTransactionStatusRows({ managerId }),
    getAwaitingPayment({ managerId }),
  ]);

  return {
    ...summarizeTransactionRows(rows),
    awaitingPayment,
  };
}

/** Transaction counts/amounts by status plus completed bookings awaiting payment. */
export async function getAdminTransactionSummary(): Promise<AdminTransactionSummary> {
  const [rows, awaitingPayment] = await Promise.all([
    loadTransactionStatusRows(),
    getAwaitingPayment({}),
  ]);

  return {
    ...summarizeTransactionRows(rows),
    awaitingPayment,
  };
}

export interface CustomerOverview {
  totalBookings: number;
  pendingRequests: number;
  confirmedBookings: number;
  completedEvents: number;
  totalAmountPaid: number;
  recentBookings: PublicBooking[];
}

export async function getCustomerOverview(
  user: AuthUser
): Promise<CustomerOverview> {
  const match: Filter<BookingDocument> = { customerId: user.id };

  const [summary, recent] = await Promise.all([
    getBookingSummary(match),
    listBookings(user, { page: 1, limit: 5, sort: "newest" }),
  ]);

  return {
    totalBookings: summary.totalBookings,
    pendingRequests: summary.pendingRequests,
    confirmedBookings: summary.confirmedBookings,
    completedEvents: summary.completedEvents,
    totalAmountPaid: summary.totalPaidAmount,
    recentBookings: recent.data,
  };
}

export interface ManagerOverview {
  totalPackages: number;
  availablePackages: number;
  unavailablePackages: number;
  totalBookingRequests: number;
  pendingRequests: number;
  confirmedBookings: number;
  rejectedBookings: number;
  completedEvents: number;
  totalRevenueReceived: number;
  successfulTransactions: number;
  pendingTransactions: number;
  transactions: AdminTransactionSummary;
  popularPackages: PopularPackage[];
  awaitingPayment: AwaitingPaymentSummary;
  monthlyRevenue: MonthlyRevenuePoint[];
  monthlyBookings: MonthlyCountPoint[];
  monthlyCompletedEvents: MonthlyCountPoint[];
  statusDistribution: StatusDistributionPoint[];
  recentBookings: PublicBooking[];
}

export interface ManagerMetricTrends {
  bookings: MetricTrend;
  completedEvents: MetricTrend;
  revenue: MetricTrend;
}

export interface ManagerMetricSparklines {
  bookings: number[];
  completedEvents: number[];
  revenue: number[];
}

export interface ManagerDashboardOverview extends ManagerOverview {
  revenueComparison: RevenueComparisonPoint[];
  monthlyBookings: MonthlyCountPoint[];
  monthlyCompletedEvents: MonthlyCountPoint[];
  trends: ManagerMetricTrends;
  sparklines: ManagerMetricSparklines;
  pendingRequestsList: PublicBooking[];
  upcomingEvents: PublicBooking[];
}

interface ManagerMetrics {
  safeMonths: number;
  summary: BookingSummary;
  availablePackages: number;
  unavailablePackages: number;
  popularPackages: PopularPackage[];
  paidStats: { revenue: number; transactions: number };
  transactionSummary: AdminTransactionSummary;
  revenue: {
    current: MonthlyRevenuePoint[];
    comparison: RevenueComparisonPoint[];
    currentTotal: number;
    previousTotal: number;
  };
  statusDistribution: StatusDistributionPoint[];
  monthlyBookings: MonthlyCountPoint[];
  monthlyCompletedEvents: MonthlyCountPoint[];
  recentBookings: PublicBooking[];
  pendingRequestsList: PublicBooking[];
  upcomingEvents: PublicBooking[];
  trends: ManagerMetricTrends;
  sparklines: ManagerMetricSparklines;
}

async function buildManagerMetrics(
  user: AuthUser,
  months: number
): Promise<ManagerMetrics> {
  const bookingMatch: Filter<BookingDocument> = { managerId: user.id };
  const txMatch: Filter<TransactionDocument> = { managerId: user.id };
  const safeMonths = clampMonths(months, 12);
  const now = new Date();
  const startOfToday = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );

  const [
    summary,
    packageAvailability,
    popularPackages,
    paidStats,
    transactionRows,
    awaitingPayment,
    revenue,
    statusDistribution,
    monthlyBookings,
    monthlyCompletedEvents,
    recent,
    pendingRequests,
    confirmedEvents,
    preparationEvents,
    inProgressEvents,
  ] = await Promise.all([
    getBookingSummary(bookingMatch),
    packages()
      .aggregate<{ _id: boolean; count: number }>([
        { $match: { managerId: user.id, status: { $ne: "archived" } } },
        { $group: { _id: "$isVisible", count: { $sum: 1 } } },
      ])
      .toArray(),
    getPopularPackages(bookingMatch, 5),
    getPaidTransactionStats(txMatch),
    loadTransactionStatusRows(txMatch),
    getAwaitingPayment(bookingMatch),
    getRevenueComparison(txMatch, safeMonths),
    getStatusDistribution(bookingMatch),
    getMonthlyBookings(bookingMatch, safeMonths),
    getMonthlyCompletedEvents(bookingMatch, safeMonths),
    listBookings(user, { page: 1, limit: 5, sort: "newest" }),
    listBookings(user, {
      page: 1,
      limit: 5,
      status: "Pending",
      sort: "newest",
    }),
    listBookings(user, {
      page: 1,
      limit: 10,
      status: "Confirmed",
      sort: "event-date",
    }),
    listBookings(user, {
      page: 1,
      limit: 10,
      status: "Preparation",
      sort: "event-date",
    }),
    listBookings(user, {
      page: 1,
      limit: 10,
      status: "In Progress",
      sort: "event-date",
    }),
  ]);

  const upcomingEvents = [
    ...confirmedEvents.data,
    ...preparationEvents.data,
    ...inProgressEvents.data,
  ]
    .filter(
      (booking) =>
        new Date(booking.eventDate).getTime() >= startOfToday.getTime()
    )
    .sort(
      (left, right) =>
        new Date(left.eventDate).getTime() - new Date(right.eventDate).getTime()
    )
    .slice(0, 5);

  const sparklines: ManagerMetricSparklines = {
    bookings: monthlyBookings.map((point) => point.count),
    completedEvents: monthlyCompletedEvents.map((point) => point.count),
    revenue: revenue.comparison.map((point) => point.current),
  };

  const availablePackages =
    packageAvailability.find((row) => row._id === true)?.count ?? 0;
  const unavailablePackages = packageAvailability
    .filter((row) => row._id !== true)
    .reduce((sum, row) => sum + row.count, 0);

  return {
    safeMonths,
    summary,
    availablePackages,
    unavailablePackages,
    popularPackages,
    paidStats,
    transactionSummary: {
      ...summarizeTransactionRows(transactionRows),
      awaitingPayment,
    },
    revenue,
    statusDistribution,
    monthlyBookings,
    monthlyCompletedEvents,
    recentBookings: recent.data,
    pendingRequestsList: pendingRequests.data,
    upcomingEvents,
    trends: {
      bookings: trendFromSeries(sparklines.bookings),
      completedEvents: trendFromSeries(sparklines.completedEvents),
      revenue: trendFromSeries(sparklines.revenue),
    },
    sparklines,
  };
}

export async function getManagerOverview(
  user: AuthUser
): Promise<ManagerOverview> {
  const metrics = await buildManagerMetrics(user, 12);

  return {
    totalPackages: metrics.availablePackages + metrics.unavailablePackages,
    availablePackages: metrics.availablePackages,
    unavailablePackages: metrics.unavailablePackages,
    totalBookingRequests: metrics.summary.totalBookings,
    pendingRequests: metrics.summary.pendingRequests,
    confirmedBookings: metrics.summary.confirmedBookings,
    rejectedBookings: metrics.summary.rejectedBookings,
    completedEvents: metrics.summary.completedEvents,
    // Only verified paid transactions count as received revenue.
    totalRevenueReceived: metrics.paidStats.revenue,
    successfulTransactions: metrics.paidStats.transactions,
    pendingTransactions: metrics.transactionSummary.pending.count,
    transactions: metrics.transactionSummary,
    popularPackages: metrics.popularPackages,
    awaitingPayment: metrics.transactionSummary.awaitingPayment,
    monthlyRevenue: metrics.revenue.current,
    monthlyBookings: metrics.monthlyBookings,
    monthlyCompletedEvents: metrics.monthlyCompletedEvents,
    statusDistribution: metrics.statusDistribution,
    recentBookings: metrics.recentBookings,
  };
}

/** Full manager dashboard payload for `/api/manager/overview`. */
export async function getManagerDashboard(
  user: AuthUser,
  months = 12
): Promise<ManagerDashboardOverview> {
  const metrics = await buildManagerMetrics(user, months);

  return {
    totalPackages: metrics.availablePackages + metrics.unavailablePackages,
    availablePackages: metrics.availablePackages,
    unavailablePackages: metrics.unavailablePackages,
    totalBookingRequests: metrics.summary.totalBookings,
    pendingRequests: metrics.summary.pendingRequests,
    confirmedBookings: metrics.summary.confirmedBookings,
    rejectedBookings: metrics.summary.rejectedBookings,
    completedEvents: metrics.summary.completedEvents,
    totalRevenueReceived: metrics.paidStats.revenue,
    successfulTransactions: metrics.paidStats.transactions,
    pendingTransactions: metrics.transactionSummary.pending.count,
    transactions: metrics.transactionSummary,
    popularPackages: metrics.popularPackages,
    awaitingPayment: metrics.transactionSummary.awaitingPayment,
    monthlyRevenue: metrics.revenue.current,
    monthlyBookings: metrics.monthlyBookings,
    monthlyCompletedEvents: metrics.monthlyCompletedEvents,
    statusDistribution: metrics.statusDistribution,
    recentBookings: metrics.recentBookings,
    revenueComparison: metrics.revenue.comparison,
    trends: metrics.trends,
    sparklines: metrics.sparklines,
    pendingRequestsList: metrics.pendingRequestsList,
    upcomingEvents: metrics.upcomingEvents,
  };
}

export interface MetricTrends {
  customers: MetricTrend;
  managers: MetricTrend;
  packages: MetricTrend;
  bookings: MetricTrend;
  completedEvents: MetricTrend;
  revenue: MetricTrend;
}

export interface MetricSparklines {
  customers: number[];
  managers: number[];
  packages: number[];
  bookings: number[];
  completedEvents: number[];
  revenue: number[];
}

export interface AdminOverview {
  totalCustomers: number;
  totalManagers: number;
  totalAdmins: number;
  totalPackages: number;
  totalBookings: number;
  completedEvents: number;
  totalRevenueReceived: number;
  successfulTransactions: number;
  awaitingPayment: AwaitingPaymentSummary;
  pendingApprovals: number;
  currentPeriodRevenue: number;
  previousPeriodRevenue: number;
  transactions: TransactionSummary;
  monthlyRevenue: MonthlyRevenuePoint[];
  revenueComparison: RevenueComparisonPoint[];
  statusDistribution: StatusDistributionPoint[];
  popularPackages: PopularPackage[];
  bookingsPerManager: ManagerBookingsStat[];
  recentBookings: PublicBooking[];
  recentManagers: AdminManager[];
  monthlyBookings: MonthlyCountPoint[];
  trends: MetricTrends;
  sparklines: MetricSparklines;
}

export interface AdminAnalytics {
  months: number;
  generatedAt: Date;
  totalCustomers: number;
  totalManagers: number;
  totalAdmins: number;
  totalPackages: number;
  totalBookings: number;
  completedEvents: number;
  totalRevenueReceived: number;
  successfulTransactions: number;
  pendingTransactions: number;
  failedTransactions: number;
  refundedTransactions: number;
  transactions: TransactionSummary;
  awaitingPayment: AwaitingPaymentSummary;
  awaitingPaymentBookings: PublicBooking[];
  currentPeriodRevenue: number;
  previousPeriodRevenue: number;
  monthlyRevenue: MonthlyRevenuePoint[];
  revenueComparison: RevenueComparisonPoint[];
  statusDistribution: StatusDistributionPoint[];
  popularPackages: PopularPackage[];
  bookingsPerManager: ManagerBookingsStat[];
  monthlyBookings: MonthlyCountPoint[];
  monthlyNewCustomers: MonthlyCountPoint[];
  monthlyNewManagers: MonthlyCountPoint[];
  monthlyNewPackages: MonthlyCountPoint[];
  monthlyCompletedEvents: MonthlyCountPoint[];
  trends: MetricTrends;
  sparklines: MetricSparklines;
}

interface AdminMetrics {
  safeMonths: number;
  roleCounts: Map<string, number>;
  bookingSummary: BookingSummary;
  totalPackages: number;
  paidStats: { revenue: number; transactions: number };
  awaitingPayment: AwaitingPaymentSummary;
  pendingApprovals: number;
  transactionRows: TransactionStatusRow[];
  revenue: {
    current: MonthlyRevenuePoint[];
    comparison: RevenueComparisonPoint[];
    currentTotal: number;
    previousTotal: number;
  };
  statusDistribution: StatusDistributionPoint[];
  popularPackages: PopularPackage[];
  bookingsPerManager: ManagerBookingsStat[];
  recentBookings: PublicBooking[];
  recentManagers: AdminManager[];
  monthlyBookings: MonthlyCountPoint[];
  monthlyNewCustomers: MonthlyCountPoint[];
  monthlyNewManagers: MonthlyCountPoint[];
  monthlyNewPackages: MonthlyCountPoint[];
  monthlyCompletedEvents: MonthlyCountPoint[];
  trends: MetricTrends;
  sparklines: MetricSparklines;
}

async function buildAdminMetrics(
  admin: AuthUser,
  months: number
): Promise<AdminMetrics> {
  const safeMonths = clampMonths(months, 12);

  const [
    roleRows,
    bookingSummary,
    totalPackages,
    paidStats,
    awaitingPayment,
    pendingApprovals,
    transactionRows,
    revenue,
    statusDistribution,
    popularPackages,
    bookingsPerManager,
    recent,
    recentManagersResult,
    monthlyBookings,
    monthlyNewCustomers,
    monthlyNewManagers,
    monthlyNewPackages,
    monthlyCompletedEvents,
  ] = await Promise.all([
    users()
      .aggregate<{ _id: string | null; count: number }>([
        {
          $group: {
            _id: { $ifNull: ["$role", "customer"] },
            count: { $sum: 1 },
          },
        },
      ])
      .toArray(),
    getBookingSummary({}),
    packages().countDocuments({ status: { $ne: "archived" } }),
    getPaidTransactionStats({}),
    getAwaitingPayment({}),
    users().countDocuments({
      role: { $in: [...ROLE_STORAGE_VALUES.manager] },
      managerApprovalStatus: "pending",
    }),
    loadTransactionStatusRows(),
    getRevenueComparison({}, safeMonths),
    getStatusDistribution({}),
    getPopularPackages({}, 5),
    getBookingsPerManager(5),
    listBookings(admin, { page: 1, limit: 5, sort: "newest" }),
    listManagers({ page: 1, limit: 5 }),
    getMonthlyBookings({}, safeMonths),
    getMonthlyNewUsers("customer", safeMonths),
    getMonthlyNewUsers("manager", safeMonths),
    getMonthlyNewPackages(safeMonths),
    getMonthlyCompletedEvents({}, safeMonths),
  ]);

  const roleCounts = new Map<string, number>();
  for (const row of roleRows) {
    const role = normalizeRole(row._id);
    roleCounts.set(role, (roleCounts.get(role) ?? 0) + row.count);
  }

  const sparklines: MetricSparklines = {
    customers: monthlyNewCustomers.map((point) => point.count),
    managers: monthlyNewManagers.map((point) => point.count),
    packages: monthlyNewPackages.map((point) => point.count),
    bookings: monthlyBookings.map((point) => point.count),
    completedEvents: monthlyCompletedEvents.map((point) => point.count),
    revenue: revenue.comparison.map((point) => point.current),
  };

  const trends: MetricTrends = {
    customers: trendFromSeries(sparklines.customers),
    managers: trendFromSeries(sparklines.managers),
    packages: trendFromSeries(sparklines.packages),
    bookings: trendFromSeries(sparklines.bookings),
    completedEvents: trendFromSeries(sparklines.completedEvents),
    revenue: trendFromSeries(sparklines.revenue),
  };

  return {
    safeMonths,
    roleCounts,
    bookingSummary,
    totalPackages,
    paidStats,
    awaitingPayment,
    pendingApprovals,
    transactionRows,
    revenue,
    statusDistribution,
    popularPackages,
    bookingsPerManager,
    recentBookings: recent.data,
    recentManagers: recentManagersResult.data,
    monthlyBookings,
    monthlyNewCustomers,
    monthlyNewManagers,
    monthlyNewPackages,
    monthlyCompletedEvents,
    trends,
    sparklines,
  };
}

export async function getAdminOverview(
  admin: AuthUser,
  months = 12
): Promise<AdminOverview> {
  const metrics = await buildAdminMetrics(admin, months);

  return {
    totalCustomers: metrics.roleCounts.get("customer") ?? 0,
    totalManagers: metrics.roleCounts.get("manager") ?? 0,
    totalAdmins: metrics.roleCounts.get("admin") ?? 0,
    totalPackages: metrics.totalPackages,
    totalBookings: metrics.bookingSummary.totalBookings,
    completedEvents: metrics.bookingSummary.completedEvents,
    totalRevenueReceived: metrics.paidStats.revenue,
    successfulTransactions: metrics.paidStats.transactions,
    awaitingPayment: metrics.awaitingPayment,
    pendingApprovals: metrics.pendingApprovals,
    currentPeriodRevenue: metrics.revenue.currentTotal,
    previousPeriodRevenue: metrics.revenue.previousTotal,
    transactions: summarizeTransactionRows(metrics.transactionRows),
    monthlyRevenue: metrics.revenue.current,
    revenueComparison: metrics.revenue.comparison,
    statusDistribution: metrics.statusDistribution,
    popularPackages: metrics.popularPackages,
    bookingsPerManager: metrics.bookingsPerManager,
    recentBookings: metrics.recentBookings,
    recentManagers: metrics.recentManagers,
    monthlyBookings: metrics.monthlyBookings,
    trends: metrics.trends,
    sparklines: metrics.sparklines,
  };
}

export async function getAdminAnalytics(
  admin: AuthUser,
  months = 12
): Promise<AdminAnalytics> {
  const metrics = await buildAdminMetrics(admin, months);
  const transactionsSummary = summarizeTransactionRows(metrics.transactionRows);
  const awaitingPaymentBookings = await listBookings(admin, {
    page: 1,
    limit: 5,
    sort: "newest",
    awaitingPayment: "true",
  });

  return {
    months: metrics.safeMonths,
    generatedAt: new Date(),
    totalCustomers: metrics.roleCounts.get("customer") ?? 0,
    totalManagers: metrics.roleCounts.get("manager") ?? 0,
    totalAdmins: metrics.roleCounts.get("admin") ?? 0,
    totalPackages: metrics.totalPackages,
    totalBookings: metrics.bookingSummary.totalBookings,
    completedEvents: metrics.bookingSummary.completedEvents,
    totalRevenueReceived: metrics.paidStats.revenue,
    successfulTransactions: metrics.paidStats.transactions,
    pendingTransactions: transactionsSummary.pending.count,
    failedTransactions: transactionsSummary.failed.count,
    refundedTransactions: transactionsSummary.refunded.count,
    transactions: transactionsSummary,
    awaitingPayment: metrics.awaitingPayment,
    awaitingPaymentBookings: awaitingPaymentBookings.data,
    currentPeriodRevenue: metrics.revenue.currentTotal,
    previousPeriodRevenue: metrics.revenue.previousTotal,
    monthlyRevenue: metrics.revenue.current,
    revenueComparison: metrics.revenue.comparison,
    statusDistribution: metrics.statusDistribution,
    popularPackages: metrics.popularPackages,
    bookingsPerManager: metrics.bookingsPerManager,
    monthlyBookings: metrics.monthlyBookings,
    monthlyNewCustomers: metrics.monthlyNewCustomers,
    monthlyNewManagers: metrics.monthlyNewManagers,
    monthlyNewPackages: metrics.monthlyNewPackages,
    monthlyCompletedEvents: metrics.monthlyCompletedEvents,
    trends: metrics.trends,
    sparklines: metrics.sparklines,
  };
}
