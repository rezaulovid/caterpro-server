import type { Filter } from "mongodb";
import { bookings, packages, transactions, users } from "../db/collections.js";
import type {
  AuthUser,
  BookingDocument,
  TransactionDocument,
} from "../types/models.js";
import { listBookings, type PublicBooking } from "./booking.service.js";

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
    amount: Math.round((row?.amount ?? 0) * 100) / 100,
  };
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
    revenue: Math.round((row?.revenue ?? 0) * 100) / 100,
    transactions: row?.transactions ?? 0,
  };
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
  const safeMonths = Math.min(Math.max(Math.trunc(months), 1), 24);
  const now = new Date();
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (safeMonths - 1), 1)
  );

  const rows = await transactions()
    .aggregate<MonthlyRevenueRow>([
      {
        $match: {
          ...match,
          status: "Paid",
          paidAt: { $gte: start },
        },
      },
      {
        $group: {
          _id: {
            $dateToString: {
              format: "%Y-%m",
              date: { $ifNull: ["$paidAt", "$createdAt"] },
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
  const points: MonthlyRevenuePoint[] = [];

  for (let index = 0; index < safeMonths; index += 1) {
    const date = new Date(
      Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index, 1)
    );
    const month = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    const row = rowMap.get(month);
    points.push({
      month,
      revenue: Math.round((row?.revenue ?? 0) * 100) / 100,
      transactions: row?.transactions ?? 0,
    });
  }

  return points;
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
  bookings: number;
  revenue: number;
}

export interface PopularPackage {
  packageId: string;
  name: string;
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
    bookings: row.bookings,
    revenue: Math.round(row.revenue * 100) / 100,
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
  limit = 10
): Promise<ManagerBookingsStat[]> {
  const rows = await bookings()
    .aggregate<ManagerBookingsRow>([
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
    revenue: Math.round(row.revenue * 100) / 100,
  }));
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
  totalBookingRequests: number;
  pendingRequests: number;
  confirmedBookings: number;
  completedEvents: number;
  totalRevenueReceived: number;
  successfulTransactions: number;
  pendingTransactions: number;
  awaitingPayment: AwaitingPaymentSummary;
  monthlyRevenue: MonthlyRevenuePoint[];
  statusDistribution: StatusDistributionPoint[];
  recentBookings: PublicBooking[];
}

export async function getManagerOverview(
  user: AuthUser
): Promise<ManagerOverview> {
  const bookingMatch: Filter<BookingDocument> = { managerId: user.id };
  const txMatch: Filter<TransactionDocument> = { managerId: user.id };

  const [
    summary,
    totalPackages,
    paidStats,
    pendingTransactions,
    awaitingPayment,
    monthlyRevenue,
    statusDistribution,
    recent,
  ] = await Promise.all([
    getBookingSummary(bookingMatch),
    packages().countDocuments({
      managerId: user.id,
      status: { $ne: "archived" },
    }),
    getPaidTransactionStats(txMatch),
    transactions().countDocuments({ managerId: user.id, status: "Pending" }),
    getAwaitingPayment(bookingMatch),
    getMonthlyRevenue(txMatch, 12),
    getStatusDistribution(bookingMatch),
    listBookings(user, { page: 1, limit: 5, sort: "newest" }),
  ]);

  return {
    totalPackages,
    totalBookingRequests: summary.totalBookings,
    pendingRequests: summary.pendingRequests,
    confirmedBookings: summary.confirmedBookings,
    completedEvents: summary.completedEvents,
    // Only verified paid transactions count as received revenue.
    totalRevenueReceived: paidStats.revenue,
    successfulTransactions: paidStats.transactions,
    pendingTransactions,
    awaitingPayment,
    monthlyRevenue,
    statusDistribution,
    recentBookings: recent.data,
  };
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
  monthlyRevenue: MonthlyRevenuePoint[];
  statusDistribution: StatusDistributionPoint[];
  popularPackages: PopularPackage[];
  bookingsPerManager: ManagerBookingsStat[];
  recentBookings: PublicBooking[];
}

export async function getAdminOverview(
  admin: AuthUser
): Promise<AdminOverview> {
  const [roleRows, bookingSummary, totalPackages, paidStats, awaitingPayment] =
    await Promise.all([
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
    ]);

  const roleCounts = new Map(
    roleRows.map((row) => [row._id ?? "customer", row.count])
  );

  const [
    monthlyRevenue,
    statusDistribution,
    popularPackages,
    bookingsPerManager,
    recent,
  ] = await Promise.all([
    getMonthlyRevenue({}, 12),
    getStatusDistribution({}),
    getPopularPackages({}, 5),
    getBookingsPerManager(5),
    listBookings(admin, { page: 1, limit: 5, sort: "newest" }),
  ]);

  return {
    totalCustomers: roleCounts.get("customer") ?? 0,
    totalManagers: roleCounts.get("manager") ?? 0,
    totalAdmins: roleCounts.get("admin") ?? 0,
    totalPackages,
    totalBookings: bookingSummary.totalBookings,
    completedEvents: bookingSummary.completedEvents,
    totalRevenueReceived: paidStats.revenue,
    successfulTransactions: paidStats.transactions,
    awaitingPayment,
    monthlyRevenue,
    statusDistribution,
    popularPackages,
    bookingsPerManager,
    recentBookings: recent.data,
  };
}
