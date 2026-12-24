import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { ObjectId } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";
import type { Express } from "express";

let mongo: MongoMemoryServer;
let app: Express;
let collections: typeof import("../src/db/collections.js");
let closeDatabase: (() => Promise<void>) | undefined;
let jwksServer: Server | undefined;
let gatewayServer: Server | undefined;
let gatewayPort = 0;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

/** Payment attempts registered by the fake gateway, keyed by tran_id. */
const initiatedPayments = new Map<string, URLSearchParams>();
const validationOverrides = new Map<string, Record<string, unknown>>();

const ADMIN_ID = "admin";
const MANAGER_1 = "manager1";
const MANAGER_2 = "manager2";
const CUSTOMER_1 = "customer1";
const CUSTOMER_2 = "customer2";

const userIds: Record<string, string> = {};
const tokens: Record<string, string> = {};

const categoryIds: Record<string, string> = {};
let manager2PackageId = "";
let weddingPackageId = "";
let corporatePackageId = "";
let birthdayPackageId = "";

let booking1Id = "";
let booking2Id = "";
let booking3Id = "";
let booking4Id = "";
let booking5Id = "";

function auth(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

function signedIpnPayload(
  fields: Record<string, string>
): Record<string, string> {
  const verifyKeys = Object.keys(fields).sort();
  const signedFields = new Map(Object.entries(fields));
  signedFields.set(
    "store_passwd",
    createHash("md5")
      .update(process.env.SSLCOMMERZ_STORE_PASSWORD as string)
      .digest("hex")
  );
  const signatureInput = [...signedFields.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => `${key[0]}=${value}`)
    .join("&");

  return {
    ...fields,
    verify_key: verifyKeys.join(","),
    verify_sign: createHash("md5").update(signatureInput).digest("hex"),
  };
}

async function signToken(
  userId: string,
  claims: { issuer?: string; audience?: string } = {}
): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setSubject(userId)
    .setIssuer(claims.issuer ?? (process.env.BETTER_AUTH_URL as string))
    .setAudience(claims.audience ?? (process.env.BETTER_AUTH_URL as string))
    .setIssuedAt()
    .setExpirationTime("2h")
    .sign(privateKey);
}

function futureDate(days = 30): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

const packageDefaults = {
  description:
    "A generous multi-course catering package with professional service and presentation.",
  image: "/images/home/package-wedding.jpg",
  menuItems: [
    {
      name: "Signature Kacchi Biryani",
      description: "Slow-cooked aromatic rice with tender meat.",
      foodCategory: "Main Course",
    },
    {
      name: "Rose Falooda",
      description: "Chilled rose dessert with vermicelli.",
      foodCategory: "Dessert",
    },
  ],
  additionalInfo: "Includes serving staff and premium tableware.",
};

function createPackage(
  token: string,
  overrides: Record<string, unknown>
): request.Test {
  return request(app)
    .post("/api/packages")
    .set(auth(token))
    .send({ ...packageDefaults, ...overrides });
}

function createBooking(
  token: string,
  body: Record<string, unknown>
): request.Test {
  return request(app)
    .post("/api/bookings")
    .set(auth(token))
    .send({
      eventType: "Wedding Reception",
      eventDate: futureDate(),
      location: "Grand Ballroom, Dhaka",
      guestCount: 100,
      specialInstructions: "Two vegetarian tables.",
      ...body,
    });
}

async function advanceBooking(
  bookingId: string,
  steps: Array<"accept" | "Preparation" | "In Progress" | "Completed">
): Promise<void> {
  for (const step of steps) {
    const response =
      step === "accept"
        ? await request(app)
            .patch(`/api/bookings/${bookingId}/decision`)
            .set(auth(tokens[MANAGER_1] as string))
            .send({ action: "accept" })
        : await request(app)
            .patch(`/api/bookings/${bookingId}/status`)
            .set(auth(tokens[MANAGER_1] as string))
            .send({ status: step });

    expect(response.status, JSON.stringify(response.body)).toBe(200);
  }
}

async function closeServer(server: Server | undefined): Promise<void> {
  if (!server) return;

  await new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  const mongoUri = mongo.getUri();

  // ---- Local JWKS endpoint replacing BetterAuth's /api/auth/jwks ----
  const keyPair = await generateKeyPair("RS256", { extractable: true });
  privateKey = keyPair.privateKey;

  const jwk = await exportJWK(keyPair.publicKey);
  jwk.kid = "test-key";
  jwk.alg = "RS256";
  jwk.use = "sig";
  const jwksBody = JSON.stringify({ keys: [jwk] });

  jwksServer = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(jwksBody);
  });
  await new Promise<void>((resolve) =>
    jwksServer?.listen(0, "127.0.0.1", resolve)
  );
  const authPort = (jwksServer.address() as AddressInfo).port;

  // ---- Fake SSLCommerz gateway --------------------------------------
  gatewayServer = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (
      req.method === "POST" &&
      url.pathname === "/gwprocess/v4/api.php"
    ) {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        const params = new URLSearchParams(body);
        const tranId = params.get("tran_id") ?? "";
        initiatedPayments.set(tranId, params);

        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            status: "SUCCESS",
            GatewayPageURL: `http://127.0.0.1:${gatewayPort}/checkout/${tranId}`,
            sessionkey: `session-${tranId}`,
          })
        );
      });
      return;
    }

    if (
      req.method === "GET" &&
      url.pathname === "/validator/api/validationserverAPI.php"
    ) {
      const valId = url.searchParams.get("val_id") ?? "";
      const tranId = valId.startsWith("val_") ? valId.slice(4) : "";
      const params = initiatedPayments.get(tranId);

      res.writeHead(200, { "content-type": "application/json" });
      if (!params) {
        res.end(JSON.stringify({ status: "INVALID", val_id: valId }));
        return;
      }

      res.end(
        JSON.stringify({
          status: "VALID",
          val_id: valId,
          tran_id: tranId,
          bank_tran_id: `BANK-${tranId}`,
          amount: params.get("total_amount"),
          currency: params.get("currency"),
          ...validationOverrides.get(valId),
        })
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) =>
    gatewayServer?.listen(0, "127.0.0.1", resolve)
  );
  gatewayPort = (gatewayServer.address() as AddressInfo).port;

  // ---- Environment must be set before importing src modules ----------
  process.env.NODE_ENV = "test";
  process.env.MONGODB_URI = mongoUri;
  process.env.MONGODB_DB = "caterpro_test";
  process.env.CLIENT_ORIGIN = "http://localhost:3000";
  process.env.API_PUBLIC_URL = "http://localhost:5000";
  process.env.BETTER_AUTH_URL = `http://127.0.0.1:${authPort}`;
  process.env.GEMINI_API_KEY = "";
  process.env.SSLCOMMERZ_STORE_ID = "test_store";
  process.env.SSLCOMMERZ_STORE_PASSWORD = "test_password";
  process.env.SSLCOMMERZ_IS_LIVE = "false";
  process.env.SSLCOMMERZ_BASE_URL = `http://127.0.0.1:${gatewayPort}`;
  process.env.PAYMENT_CURRENCY = "BDT";
  process.env.CLIENT_PAYMENT_SUCCESS_URL =
    "http://localhost:3000/payment/success";
  process.env.CLIENT_PAYMENT_FAIL_URL =
    "http://localhost:3000/payment/failed";
  process.env.CLIENT_PAYMENT_CANCEL_URL =
    "http://localhost:3000/payment/cancelled";

  const mongoModule = await import("../src/db/mongo.js");
  const indexModule = await import("../src/db/indexes.js");
  collections = await import("../src/db/collections.js");
  const appModule = await import("../src/app.js");

  await mongoModule.connectToDatabase();
  await indexModule.ensureIndexes();
  closeDatabase = mongoModule.closeDatabase;
  app = appModule.createApp();

  // ---- Users (normally created by BetterAuth) ------------------------
  const now = new Date();
  const insertUser = async (
    key: string,
    name: string,
    email: string,
    role: "customer" | "manager" | "admin"
  ): Promise<void> => {
    const _id = new ObjectId();
    await collections.users().insertOne({
      _id,
      name,
      email,
      emailVerified: true,
      role,
      image: null,
      phone: "01700000000",
      address: "Dhaka, Bangladesh",
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    userIds[key] = _id.toHexString();
    tokens[key] = await signToken(_id.toHexString());
  };

  await insertUser(ADMIN_ID, "Amina Admin", "admin@caterpro.test", "admin");
  await insertUser(MANAGER_1, "Chef Karim", "karim@caterpro.test", "manager");
  await insertUser(MANAGER_2, "Chef Nabila", "nabila@caterpro.test", "manager");
  await insertUser(CUSTOMER_1, "Rahim Customer", "rahim@caterpro.test", "customer");
  await insertUser(CUSTOMER_2, "Sara Customer", "sara@caterpro.test", "customer");

  // ---- Required categories -------------------------------------------
  for (const category of [
    {
      key: "wedding",
      payload: {
        name: "Wedding Catering",
        slug: "wedding",
        description: "Elegant catering for weddings and receptions.",
        icon: "wedding",
      },
    },
    {
      key: "corporate",
      payload: {
        name: "Corporate Catering",
        slug: "corporate",
        description: "Polished catering for meetings and company events.",
        icon: "corporate",
      },
    },
    {
      key: "birthday",
      payload: {
        name: "Birthday Catering",
        slug: "birthday",
        description: "Fun party menus and cakes for birthdays.",
        icon: "birthday",
      },
    },
  ]) {
    const response = await request(app)
      .post("/api/categories")
      .set(auth(tokens[ADMIN_ID] as string))
      .send(category.payload);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    categoryIds[category.key] = response.body.data.id as string;
  }
});

afterAll(async () => {
  await closeDatabase?.();
  await mongo?.stop();
  await closeServer(jwksServer);
  await closeServer(gatewayServer);
});

describe("health and public catalogue", () => {
  it("returns the root API health response", async () => {
    const response = await request(app).get("/");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      message: "CaterPro API is running!",
      status: "healthy",
    });
  });

  it("reports health with connected database", async () => {
    const response = await request(app).get("/api/health");
    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe("ok");
    expect(response.body.data.database).toBe("connected");
    expect(response.body.data.features.payments).toBe(true);
    expect(response.body.data.features.assistant).toBe(false);
  });

  it("blocks pending and rejected managers from publishing or booking packages", async () => {
    const managerObjectId = new ObjectId(userIds[MANAGER_1]);

    await collections.users().updateOne(
      { _id: managerObjectId },
      { $set: { managerApprovalStatus: "pending" } }
    );

    const pendingCreate = await createPackage(
      tokens[MANAGER_1] as string,
      {
        name: "Pending Manager Feast",
        categoryId: categoryIds.wedding,
        pricePerPerson: 1000,
        minimumGuests: 20,
      }
    );
    expect(pendingCreate.status).toBe(403);

    await collections.users().updateOne(
      { _id: managerObjectId },
      { $set: { managerApprovalStatus: "rejected" } }
    );

    const rejectedCreate = await createPackage(
      tokens[MANAGER_1] as string,
      {
        name: "Rejected Manager Feast",
        categoryId: categoryIds.wedding,
        pricePerPerson: 1000,
        minimumGuests: 20,
      }
    );
    expect(rejectedCreate.status).toBe(403);

    await collections.users().updateOne(
      { _id: managerObjectId },
      { $set: { managerApprovalStatus: "approved" } }
    );
  });

  it("exposes public categories and restricts creation to admins", async () => {
    const publicList = await request(app).get("/api/categories");
    expect(publicList.status).toBe(200);
    expect(publicList.body.data.length).toBeGreaterThanOrEqual(3);

    const noAuth = await request(app).post("/api/categories").send({
      name: "Snack Catering",
      description: "Not allowed without a token.",
    });
    expect(noAuth.status).toBe(401);

    const customerAttempt = await request(app)
      .post("/api/categories")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ name: "Snack Catering", description: "Not allowed." });
    expect(customerAttempt.status).toBe(403);

    const adminCreate = await request(app)
      .post("/api/categories")
      .set(auth(tokens[ADMIN_ID] as string))
      .send({
        name: "Outdoor Catering",
        description: "Open-air catering for outdoor events.",
        icon: "outdoor",
      });
    expect(adminCreate.status).toBe(201);
    expect(adminCreate.body.data.slug).toBe("outdoor-catering");

    const duplicate = await request(app)
      .post("/api/categories")
      .set(auth(tokens[ADMIN_ID] as string))
      .send({
        name: "Outdoor Catering",
        description: "Duplicate category should be rejected.",
      });
    expect(duplicate.status).toBe(409);
  });

  it("enforces RBAC on package creation and ignores client-controlled featured flag", async () => {
    const noAuth = await request(app).post("/api/packages").send({});
    expect(noAuth.status).toBe(401);

    const customerAttempt = await createPackage(
      tokens[CUSTOMER_1] as string,
      {
        name: "Customer Package",
        categoryId: categoryIds.wedding,
        pricePerPerson: 500,
        minimumGuests: 20,
      }
    );
    expect(customerAttempt.status).toBe(403);

    const managerAttempt = await createPackage(tokens[MANAGER_1] as string, {
      name: "Invalid Package Missing Fields",
    });
    expect(managerAttempt.status).toBe(422);

    const wedding = await createPackage(tokens[MANAGER_1] as string, {
      name: "Wedding Feast",
      description:
        "An elegant multi-course wedding menu with live stations and formal service.",
      categoryId: categoryIds.wedding,
      pricePerPerson: 1200,
      minimumGuests: 100,
      featured: true,
    });
    expect(wedding.status, JSON.stringify(wedding.body)).toBe(201);
    expect(wedding.body.data.featured).toBe(false);
    expect(wedding.body.data.manager.id).toBe(userIds[MANAGER_1]);
    expect(wedding.body.data.menuItems).toHaveLength(2);
    weddingPackageId = wedding.body.data.id as string;

    const corporate = await createPackage(tokens[MANAGER_1] as string, {
      name: "Corporate Lunch",
      description:
        "A polished corporate buffet with salads, mains, desserts and refreshments.",
      categoryId: categoryIds.corporate,
      pricePerPerson: 800,
      minimumGuests: 50,
    });
    expect(corporate.status).toBe(201);
    corporatePackageId = corporate.body.data.id as string;

    const birthday = await createPackage(tokens[MANAGER_1] as string, {
      name: "Birthday Bash",
      description:
        "Colourful party platters, celebration cakes and crowd-pleasing favourites.",
      categoryId: categoryIds.birthday,
      pricePerPerson: 500,
      minimumGuests: 30,
    });
    expect(birthday.status).toBe(201);
    birthdayPackageId = birthday.body.data.id as string;

    const managerTwo = await createPackage(tokens[MANAGER_2] as string, {
      name: "Garden Soiree",
      description:
        "A relaxed garden party menu with grilled platters and seasonal sides.",
      categoryId: categoryIds.wedding,
      pricePerPerson: 1500,
      minimumGuests: 40,
    });
    expect(managerTwo.status).toBe(201);
    manager2PackageId = managerTwo.body.data.id as string;
  });

  it("keeps package ownership enforced on update and delete", async () => {
    const otherManagerUpdate = await request(app)
      .patch(`/api/packages/${manager2PackageId}`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ pricePerPerson: 1 });
    expect(otherManagerUpdate.status).toBe(403);

    const otherManagerDelete = await request(app)
      .delete(`/api/packages/${manager2PackageId}`)
      .set(auth(tokens[MANAGER_1] as string));
    expect(otherManagerDelete.status).toBe(403);

    const customerUpdate = await request(app)
      .patch(`/api/packages/${manager2PackageId}`)
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ pricePerPerson: 1 });
    expect(customerUpdate.status).toBe(403);
  });

  it("rejects assigning an inactive category to an existing package", async () => {
    await collections.categories().updateOne(
      { _id: new ObjectId(categoryIds.wedding) },
      { $set: { isActive: false } }
    );
    const update = await request(app)
      .patch(`/api/packages/${weddingPackageId}`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ categoryId: categoryIds.wedding });
    expect(update.status).toBe(400);

    await collections.categories().updateOne(
      { _id: new ObjectId(categoryIds.wedding) },
      { $set: { isActive: true } }
    );
  });
});

describe("backend-driven package search, filters, sorting and pagination", () => {
  it("rejects an inverted price range", async () => {
    const response = await request(app).get(
      "/api/packages?minPrice=10000&maxPrice=1000"
    );
    expect(response.status).toBe(422);
  });

  it("accepts challenge sort aliases and pagination compatibility fields", async () => {
    const response = await request(app).get(
      "/api/packages?sort=price_asc&page=1&limit=2"
    );
    expect(response.status).toBe(200);
    expect(response.body.pagination.currentPage).toBe(1);
    expect(response.body.pagination.totalItems).toBe(
      response.body.pagination.total
    );
  });

  it("searches by name", async () => {
    const response = await request(app).get("/api/packages?search=Feast");
    expect(response.status).toBe(200);
    expect(response.body.pagination.total).toBe(1);
    expect(response.body.data[0].name).toBe("Wedding Feast");
  });

  it("filters by category slug and price range", async () => {
    const byCategory = await request(app).get(
      "/api/packages?category=corporate"
    );
    expect(byCategory.status).toBe(200);
    expect(byCategory.body.pagination.total).toBe(1);
    expect(byCategory.body.data[0].name).toBe("Corporate Lunch");

    const byPrice = await request(app).get(
      "/api/packages?minPrice=600&maxPrice=1300"
    );
    expect(byPrice.status).toBe(200);
    const names = byPrice.body.data.map(
      (item: { name: string }) => item.name
    );
    expect(names).toEqual(expect.arrayContaining(["Wedding Feast", "Corporate Lunch"]));
    expect(names).not.toContain("Birthday Bash");
    expect(names).not.toContain("Garden Soiree");

    const noMatch = await request(app).get(
      "/api/packages?category=wedding&maxPrice=100"
    );
    expect(noMatch.status).toBe(200);
    expect(noMatch.body.pagination.total).toBe(0);
    expect(noMatch.body.data).toEqual([]);
  });

  it("sorts by price in both directions", async () => {
    const lowToHigh = await request(app).get(
      "/api/packages?sort=price-asc&limit=12"
    );
    const ascending = lowToHigh.body.data.map(
      (item: { pricePerPerson: number }) => item.pricePerPerson
    );
    expect(ascending).toEqual([...ascending].sort((a, b) => a - b));

    const highToLow = await request(app).get(
      "/api/packages?sort=price-desc&limit=12"
    );
    const descending = highToLow.body.data.map(
      (item: { pricePerPerson: number }) => item.pricePerPerson
    );
    expect(descending).toEqual([...descending].sort((a, b) => b - a));
    expect(lowToHigh.body.pagination.total).toBe(4);
  });

  it("paginates with an accurate total count", async () => {
    const page1 = await request(app).get(
      "/api/packages?sort=price-asc&page=1&limit=2"
    );
    expect(page1.status).toBe(200);
    expect(page1.body.pagination).toMatchObject({
      page: 1,
      limit: 2,
      total: 4,
      totalPages: 2,
    });
    expect(page1.body.data).toHaveLength(2);

    const page2 = await request(app).get(
      "/api/packages?sort=price-asc&page=2&limit=2"
    );
    expect(page2.body.pagination.page).toBe(2);
    expect(page2.body.data).toHaveLength(2);

    const ids1 = page1.body.data.map((item: { id: string }) => item.id);
    const ids2 = page2.body.data.map((item: { id: string }) => item.id);
    expect(ids1.filter((id: string) => ids2.includes(id))).toEqual([]);
  });

  it("supports featured filtering controlled by admins", async () => {
    const managerAttempt = await request(app)
      .patch(`/api/packages/${weddingPackageId}`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ featured: true });
    expect(managerAttempt.status).toBe(200);
    expect(managerAttempt.body.data.featured).toBe(false);

    const adminFeature = await request(app)
      .patch(`/api/packages/${weddingPackageId}`)
      .set(auth(tokens[ADMIN_ID] as string))
      .send({ featured: true });
    expect(adminFeature.status).toBe(200);
    expect(adminFeature.body.data.featured).toBe(true);

    const featured = await request(app).get("/api/packages?featured=true");
    expect(featured.status).toBe(200);
    expect(featured.body.pagination.total).toBe(1);
    expect(featured.body.data[0].id).toBe(weddingPackageId);
  });

  it("returns complete package detail with embedded menu and manager info", async () => {
    const response = await request(app).get(`/api/packages/${weddingPackageId}`);
    expect(response.status).toBe(200);
    expect(response.body.data.menuItems).toHaveLength(2);
    expect(response.body.data.menuItems[0]).toHaveProperty("foodCategory");
    expect(response.body.data.manager).toMatchObject({
      id: userIds[MANAGER_1],
      name: "Chef Karim",
    });
  });
});

describe("booking lifecycle and business rules", () => {
  it("creates a booking with a server-calculated total, ignoring client amounts", async () => {
    const response = await createBooking(tokens[CUSTOMER_1] as string, {
      packageId: weddingPackageId,
      guestCount: 100,
      totalAmount: 1,
      pricePerPerson: 1,
      paymentStatus: "Paid",
      status: "Completed",
    });

    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const booking = response.body.data;
    expect(booking.totalAmount).toBe(120_000);
    expect(booking.status).toBe("Pending");
    expect(booking.paymentStatus).toBe("Unpaid");
    expect(booking.allowedActions).toMatchObject({
      canCancel: true,
      canPay: false,
      canDecide: false,
    });
    booking1Id = booking.id as string;
  });

  it("lists bookings at the mounted API path with role-scoped results", async () => {
    const missingApiPrefix = await request(app)
      .get("/bookings")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(missingApiPrefix.status).toBe(404);
    expect(missingApiPrefix.body.error.code).toBe("ROUTE_NOT_FOUND");

    const unauthenticated = await request(app).get("/api/bookings");
    expect(unauthenticated.status).toBe(401);

    const customer = await request(app)
      .get("/api/bookings?page=1&limit=1")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(customer.status).toBe(200);
    expect(customer.body).toMatchObject({
      success: true,
      pagination: { page: 1, limit: 1, total: 1, totalPages: 1 },
    });
    expect(customer.body.data).toHaveLength(1);
    expect(customer.body.data[0]).toMatchObject({
      id: booking1Id,
      customer: {
        id: userIds[CUSTOMER_1],
        name: "Rahim Customer",
        email: "rahim@caterpro.test",
      },
      package: { name: "Wedding Feast" },
      guestCount: 100,
      totalAmount: 120_000,
      paymentStatus: "Unpaid",
    });

    const otherCustomer = await request(app)
      .get("/api/bookings")
      .set(auth(tokens[CUSTOMER_2] as string));
    expect(otherCustomer.status).toBe(200);
    expect(otherCustomer.body.data).toEqual([]);

    const manager = await request(app)
      .get("/api/bookings")
      .set(auth(tokens[MANAGER_1] as string));
    expect(manager.status).toBe(200);
    expect(manager.body.data.map((booking: { id: string }) => booking.id)).toContain(
      booking1Id
    );

    const otherManager = await request(app)
      .get("/api/bookings")
      .set(auth(tokens[MANAGER_2] as string));
    expect(otherManager.status).toBe(200);
    expect(otherManager.body.data).toEqual([]);

    const admin = await request(app)
      .get("/api/bookings")
      .set(auth(tokens[ADMIN_ID] as string));
    expect(admin.status).toBe(200);
    expect(admin.body.data.map((booking: { id: string }) => booking.id)).toContain(
      booking1Id
    );
  });

  it("rejects incomplete, past-dated and below-minimum bookings", async () => {
    const belowMinimum = await createBooking(tokens[CUSTOMER_1] as string, {
      packageId: weddingPackageId,
      guestCount: 99,
    });
    expect(belowMinimum.status).toBe(400);

    const pastDate = await createBooking(tokens[CUSTOMER_1] as string, {
      packageId: weddingPackageId,
      guestCount: 100,
      eventDate: new Date(Date.now() - 86_400_000).toISOString(),
    });
    expect(pastDate.status).toBe(422);

    const missingLocation = await createBooking(tokens[CUSTOMER_1] as string, {
      packageId: weddingPackageId,
      guestCount: 100,
      location: "",
    });
    expect(missingLocation.status).toBe(422);

    const unknownPackage = await createBooking(tokens[CUSTOMER_1] as string, {
      packageId: new ObjectId().toHexString(),
      guestCount: 100,
    });
    expect(unknownPackage.status).toBe(404);
  });

  it("prevents cross-user access and premature reviews", async () => {
    const otherCustomer = await request(app)
      .get(`/api/bookings/${booking1Id}`)
      .set(auth(tokens[CUSTOMER_2] as string));
    expect(otherCustomer.status).toBe(403);

    const otherManager = await request(app)
      .patch(`/api/bookings/${booking1Id}/decision`)
      .set(auth(tokens[MANAGER_2] as string))
      .send({ action: "accept" });
    expect(otherManager.status).toBe(403);

    const customerDecision = await request(app)
      .patch(`/api/bookings/${booking1Id}/decision`)
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ action: "accept" });
    expect(customerDecision.status).toBe(403);

    const customerStatus = await request(app)
      .patch(`/api/bookings/${booking1Id}/status`)
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ status: "Completed" });
    expect(customerStatus.status).toBe(403);

    const prematureReview = await request(app)
      .post("/api/reviews")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({
        bookingId: booking1Id,
        rating: 5,
        review: "The food was excellent and the staff were wonderful.",
      });
    expect(prematureReview.status).toBe(400);
  });

  it("accepts a request, enforces event progression and blocks early payment", async () => {
    const accept = await request(app)
      .patch(`/api/bookings/${booking1Id}/decision`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ action: "accept" });
    expect(accept.status).toBe(200);
    expect(accept.body.data.status).toBe("Confirmed");
    expect(accept.body.data.paymentStatus).toBe("Unpaid");

    const duplicateAccept = await request(app)
      .patch(`/api/bookings/${booking1Id}/decision`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ action: "accept" });
    expect(duplicateAccept.status).toBe(400);

    const earlyPayment = await request(app)
      .post("/api/payments/initiate")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ bookingId: booking1Id });
    expect(earlyPayment.status).toBe(400);

    const skipStep = await request(app)
      .patch(`/api/bookings/${booking1Id}/status`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ status: "Completed" });
    expect(skipStep.status).toBe(400);

    const paymentFromManager = await request(app)
      .patch(`/api/bookings/${booking1Id}/status`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ status: "Preparation", paymentStatus: "Paid" });
    expect(paymentFromManager.status).toBe(200);
    expect(paymentFromManager.body.data.paymentStatus).toBe("Unpaid");

    const inProgress = await request(app)
      .patch(`/api/bookings/${booking1Id}/status`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ status: "In Progress" });
    expect(inProgress.status).toBe(200);

    const stillEarly = await request(app)
      .post("/api/payments/initiate")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ bookingId: booking1Id });
    expect(stillEarly.status).toBe(400);

    const completed = await request(app)
      .patch(`/api/bookings/${booking1Id}/status`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ status: "Completed", paymentStatus: "Paid" });
    expect(completed.status).toBe(200);
    expect(completed.body.data.status).toBe("Completed");
    expect(completed.body.data.paymentStatus).toBe("Unpaid");

    const detail = await request(app)
      .get(`/api/bookings/${booking1Id}`)
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(detail.status).toBe(200);
    expect(detail.body.data.allowedActions).toMatchObject({
      canCancel: false,
      canPay: true,
      canDecide: false,
      canUpdateStatus: false,
    });

    const cancelAfterConfirm = await request(app)
      .patch(`/api/bookings/${booking1Id}/cancel`)
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({});
    expect(cancelAfterConfirm.status).toBe(400);
  });

  it("allows cancelling only pending requests and requires a rejection reason", async () => {
    const pending = await createBooking(tokens[CUSTOMER_2] as string, {
      packageId: birthdayPackageId,
      eventType: "Birthday Party",
      guestCount: 30,
    });
    expect(pending.status).toBe(201);
    booking2Id = pending.body.data.id as string;
    expect(pending.body.data.totalAmount).toBe(15_000);

    const cancel = await request(app)
      .patch(`/api/bookings/${booking2Id}/cancel`)
      .set(auth(tokens[CUSTOMER_2] as string))
      .send({ reason: "Changed the party date." });
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.status).toBe("Cancelled");

    const cancelAgain = await request(app)
      .patch(`/api/bookings/${booking2Id}/cancel`)
      .set(auth(tokens[CUSTOMER_2] as string))
      .send({});
    expect(cancelAgain.status).toBe(400);

    const toReject = await createBooking(tokens[CUSTOMER_2] as string, {
      packageId: corporatePackageId,
      eventType: "Corporate Seminar",
      guestCount: 50,
    });
    expect(toReject.status).toBe(201);
    booking3Id = toReject.body.data.id as string;
    expect(toReject.body.data.totalAmount).toBe(40_000);

    const rejectWithoutReason = await request(app)
      .patch(`/api/bookings/${booking3Id}/decision`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ action: "reject" });
    expect(rejectWithoutReason.status).toBe(400);

    const reject = await request(app)
      .patch(`/api/bookings/${booking3Id}/decision`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ action: "reject", reason: "Fully booked on that date." });
    expect(reject.status).toBe(200);
    expect(reject.body.data.status).toBe("Rejected");
    expect(reject.body.data.rejectionReason).toBe("Fully booked on that date.");
  });

  it("preserves booking snapshots and archives booked packages instead of deleting them", async () => {
    const priceChange = await request(app)
      .patch(`/api/packages/${weddingPackageId}`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ pricePerPerson: 2000 });
    expect(priceChange.status).toBe(200);

    const snapshot = await request(app)
      .get(`/api/bookings/${booking1Id}`)
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(snapshot.body.data.package.pricePerPerson).toBe(1200);
    expect(snapshot.body.data.totalAmount).toBe(120_000);

    const publicDetail = await request(app).get(
      `/api/packages/${weddingPackageId}`
    );
    expect(publicDetail.body.data.pricePerPerson).toBe(2000);

    const deletion = await request(app)
      .delete(`/api/packages/${weddingPackageId}`)
      .set(auth(tokens[MANAGER_1] as string));
    expect(deletion.status).toBe(200);
    expect(deletion.body.data).toMatchObject({
      archived: true,
      deleted: false,
    });

    const hidden = await request(app).get(
      `/api/packages/${weddingPackageId}`
    );
    expect(hidden.status).toBe(404);

    const stillIntact = await request(app)
      .get(`/api/bookings/${booking1Id}`)
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(stillIntact.status).toBe(200);
    expect(stillIntact.body.data.package.name).toBe("Wedding Feast");
    expect(stillIntact.body.data.package.menuItems).toHaveLength(2);
  });

  it("accepts a review only after completion and moderates it before publishing", async () => {
    const create = await request(app)
      .post("/api/reviews")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({
        bookingId: booking1Id,
        rating: 5,
        review: "Outstanding food, punctual service and beautiful presentation.",
      });
    expect(create.status).toBe(201);
    expect(create.body.data.approvalStatus).toBe("pending");
    const reviewId = create.body.data.id as string;

    const duplicate = await request(app)
      .post("/api/reviews")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({
        bookingId: booking1Id,
        rating: 4,
        review: "Trying to submit a second review for the same booking.",
      });
    expect(duplicate.status).toBe(409);

    const hiddenFromPublic = await request(app).get("/api/reviews");
    expect(hiddenFromPublic.status).toBe(200);
    expect(hiddenFromPublic.body.pagination.total).toBe(0);

    const managerModerate = await request(app)
      .patch(`/api/reviews/${reviewId}/approval`)
      .set(auth(tokens[MANAGER_1] as string))
      .send({ status: "approved" });
    expect(managerModerate.status).toBe(403);

    const approve = await request(app)
      .patch(`/api/reviews/${reviewId}/approval`)
      .set(auth(tokens[ADMIN_ID] as string))
      .send({ status: "approved" });
    expect(approve.status).toBe(200);
    expect(approve.body.data.approvalStatus).toBe("approved");

    const publicReviews = await request(app).get(
      "/api/reviews?status=approved"
    );
    expect(publicReviews.body.pagination.total).toBe(1);
    expect(publicReviews.body.data[0].review).toContain("Outstanding food");

    const managerReviews = await request(app)
      .get("/api/manager/reviews")
      .set(auth(tokens[MANAGER_1] as string));
    expect(managerReviews.status).toBe(200);
    expect(managerReviews.body.data).toHaveLength(1);
  });
});

describe("payments, server-side verification and analytics", () => {
  it("initiates payment only after completion and records failures without marking Paid", async () => {
    const initiate = await request(app)
      .post("/api/payments/initiate")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ bookingId: booking1Id });

    expect(initiate.status, JSON.stringify(initiate.body)).toBe(201);
    const { transactionId, gatewayUrl, amount, currency } = initiate.body.data;
    expect(transactionId).toMatch(/^TXN-[0-9A-Z]+$/);
    expect(transactionId.length).toBeLessThanOrEqual(30);
    expect(amount).toBe(120_000);
    expect(currency).toBe("BDT");
    expect(gatewayUrl).toContain(transactionId);

    const gatewayParams = initiatedPayments.get(transactionId);
    expect(gatewayParams?.get("total_amount")).toBe("120000.00");
    expect(gatewayParams?.get("store_id")).toBe("test_store");
    expect(gatewayParams?.get("ipn_url")).toBe(
      "http://localhost:5000/api/payments/ipn"
    );

    const pendingBooking = await request(app)
      .get(`/api/bookings/${booking1Id}`)
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(pendingBooking.body.data.paymentStatus).toBe("Pending");

    const invalidIpn = await request(app)
      .post("/api/payments/ipn")
      .type("form")
      .send(
        signedIpnPayload({
          tran_id: transactionId,
          val_id: "val_unknown",
          status: "VALID",
        })
      );
    expect(invalidIpn.status).toBe(200);
    expect(invalidIpn.text).toBe("VALID");

    const afterFailure = await request(app)
      .get(`/api/bookings/${booking1Id}`)
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(afterFailure.body.data.paymentStatus).toBe("Unpaid");
    expect(afterFailure.body.data.status).toBe("Completed");

    const history = await request(app)
      .get("/api/payments")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(history.status).toBe(200);
    expect(history.body.data).toHaveLength(1);
    expect(history.body.data[0].status).toBe("Failed");

    const otherCustomer = await request(app)
      .get(`/api/payments/${history.body.data[0].id}`)
      .set(auth(tokens[CUSTOMER_2] as string));
    expect(otherCustomer.status).toBe(403);

    const awaiting = await request(app)
      .get("/api/admin/awaiting-payments")
      .set(auth(tokens[ADMIN_ID] as string));
    expect(awaiting.status).toBe(200);
    expect(
      awaiting.body.data.some(
        (booking: { id: string }) => booking.id === booking1Id
      )
    ).toBe(true);

    const customerAdminRoute = await request(app)
      .get("/api/admin/awaiting-payments")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(customerAdminRoute.status).toBe(403);
  });

  it("verifies the gateway response server-side and prevents duplicate successful payments", async () => {
    const retry = await request(app)
      .post("/api/payments/initiate")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ bookingId: booking1Id });
    expect(retry.status).toBe(201);
    const transactionId = retry.body.data.transactionId as string;

    const ipn = await request(app)
      .post("/api/payments/ipn")
      .type("form")
      .send(
        signedIpnPayload({
          tran_id: transactionId,
          val_id: `val_${transactionId}`,
          status: "VALID",
          amount: "120000.00",
          currency: "BDT",
        })
      );
    expect(ipn.status).toBe(200);
    expect(ipn.text).toBe("VALID");
    const storedPayment = await collections
      .transactions()
      .findOne({ transactionId });
    expect(storedPayment?.gatewayValidationId).toBe(`val_${transactionId}`);

    const paidBooking = await request(app)
      .get(`/api/bookings/${booking1Id}`)
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(paidBooking.body.data.paymentStatus).toBe("Paid");
    expect(paidBooking.body.data.allowedActions.canPay).toBe(false);

    // Replaying the same verified IPN is idempotent.
    const replay = await request(app)
      .post("/api/payments/ipn")
      .type("form")
      .send(
        signedIpnPayload({
          tran_id: transactionId,
          val_id: `val_${transactionId}`,
          status: "VALID",
          amount: "120000.00",
          currency: "BDT",
        })
      );
    expect(replay.status).toBe(200);
    expect(replay.text).toBe("VALID");

    const paidList = await request(app)
      .get("/api/payments?status=Paid")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(paidList.body.data).toHaveLength(1);
    expect(paidList.body.data[0].transactionId).toBe(transactionId);

    const secondAttempt = await request(app)
      .post("/api/payments/initiate")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ bookingId: booking1Id });
    expect(secondAttempt.status).toBe(409);

    const listTransactions = await request(app)
      .get("/api/admin/transactions")
      .set(auth(tokens[ADMIN_ID] as string));
    expect(listTransactions.status).toBe(200);
    expect(listTransactions.body.pagination.total).toBe(2);

    const searchQuery = new URLSearchParams({
      search: transactionId,
      paymentMethod: "SSLCommerz",
      dateFrom: "2000-01-01T00:00:00.000Z",
      dateTo: "2999-12-31T23:59:59.999Z",
    });
    const filteredTransactions = await request(app)
      .get(`/api/admin/transactions?${searchQuery.toString()}`)
      .set(auth(tokens[ADMIN_ID] as string));
    expect(filteredTransactions.status).toBe(200);
    expect(filteredTransactions.body.pagination.total).toBe(1);
    expect(filteredTransactions.body.data[0].transactionId).toBe(transactionId);

    const invertedDateRange = new URLSearchParams({
      dateFrom: "2999-12-31T23:59:59.999Z",
      dateTo: "2000-01-01T00:00:00.000Z",
    });
    const invalidRange = await request(app)
      .get(`/api/admin/transactions?${invertedDateRange.toString()}`)
      .set(auth(tokens[ADMIN_ID] as string));
    expect(invalidRange.status).toBe(422);

    const transactionRow = (
      listTransactions.body.data as Array<{
        id: string;
        transactionId: string;
      }>
    ).find((item) => item.transactionId === transactionId);
    expect(transactionRow).toBeDefined();
    if (!transactionRow) throw new Error("Paid transaction was not listed.");

    const transactionDetail = await request(app)
      .get(`/api/admin/transactions/${transactionRow.id}`)
      .set(auth(tokens[ADMIN_ID] as string));
    expect(transactionDetail.status).toBe(200);
    expect(transactionDetail.body.data).toMatchObject({
      transactionId,
      customer: { email: "rahim@caterpro.test" },
      booking: { id: booking1Id, status: "Completed", totalAmount: 120_000 },
      package: { name: "Wedding Feast", pricePerPerson: 1_200 },
      gatewayVerification: {
        result: "Verified",
        validationId: `val_${transactionId}`,
        transactionReference: `BANK-${transactionId}`,
        status: "VALID",
      },
    });
    expect(transactionDetail.body.data.gatewayResponse).toBeUndefined();
    expect(transactionDetail.body.data.gatewayUrl).toBeUndefined();

    const managerTransactionDetail = await request(app)
      .get(`/api/admin/transactions/${transactionRow.id}`)
      .set(auth(tokens[MANAGER_1] as string));
    expect(managerTransactionDetail.status).toBe(403);

    const summaryBeforeRefund = await request(app)
      .get("/api/admin/transactions/summary")
      .set(auth(tokens[ADMIN_ID] as string));
    const transactionObjectId = new ObjectId(transactionRow.id);
    await collections.transactions().updateOne(
      { _id: transactionObjectId },
      { $set: { status: "Refunded" } }
    );
    await collections.bookings().updateOne(
      { _id: new ObjectId(booking1Id) },
      { $set: { paymentStatus: "Refunded" } }
    );
    const summaryAfterRefund = await request(app)
      .get("/api/admin/transactions/summary")
      .set(auth(tokens[ADMIN_ID] as string));
    expect(summaryAfterRefund.body.data.revenueReceived).toBe(
      summaryBeforeRefund.body.data.revenueReceived - 120_000
    );
    expect(summaryAfterRefund.body.data.refunded.count).toBe(
      summaryBeforeRefund.body.data.refunded.count + 1
    );
    await collections.transactions().updateOne(
      { _id: transactionObjectId },
      { $set: { status: "Paid" } }
    );
    await collections.bookings().updateOne(
      { _id: new ObjectId(booking1Id) },
      { $set: { paymentStatus: "Paid" } }
    );
  });

  it("verifies success callbacks before redirecting and marks the booking Paid", async () => {
    const created = await createBooking(tokens[CUSTOMER_2] as string, {
      packageId: corporatePackageId,
      eventType: "Corporate Conference",
      guestCount: 60,
    });
    expect(created.status).toBe(201);
    booking4Id = created.body.data.id as string;
    expect(created.body.data.totalAmount).toBe(48_000);

    await advanceBooking(booking4Id, [
      "accept",
      "Preparation",
      "In Progress",
      "Completed",
    ]);

    const initiate = await request(app)
      .post("/api/payments/initiate")
      .set(auth(tokens[CUSTOMER_2] as string))
      .send({ bookingId: booking4Id });
    expect(initiate.status).toBe(201);
    const transactionId = initiate.body.data.transactionId as string;

    const callback = await request(app)
      .post("/api/payments/callback/success")
      .set("Origin", "https://sandbox.sslcommerz.com")
      .type("form")
      .send({ tran_id: transactionId, val_id: `val_${transactionId}` });

    expect(callback.status).toBe(302);
    expect(callback.headers.location).toContain(
      "http://localhost:3000/payment/success"
    );
    expect(callback.headers.location).toContain("status=success");
    expect(callback.headers.location).toContain(transactionId);

    const booking = await request(app)
      .get(`/api/bookings/${booking4Id}`)
      .set(auth(tokens[CUSTOMER_2] as string));
    expect(booking.body.data.paymentStatus).toBe("Paid");
  });

  it("still rejects browser API requests from unapproved origins", async () => {
    const denied = await request(app)
      .get("/api/payments")
      .set("Origin", "https://sandbox.sslcommerz.com")
      .set(auth(tokens[CUSTOMER_2] as string));

    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("CORS_ORIGIN_DENIED");
  });

  it("reports completed but unpaid bookings as awaiting payment", async () => {
    const created = await createBooking(tokens[CUSTOMER_2] as string, {
      packageId: corporatePackageId,
      eventType: "Corporate Workshop",
      guestCount: 50,
    });
    expect(created.status).toBe(201);
    booking5Id = created.body.data.id as string;
    expect(created.body.data.totalAmount).toBe(40_000);

    await advanceBooking(booking5Id, [
      "accept",
      "Preparation",
      "In Progress",
      "Completed",
    ]);

    const detail = await request(app)
      .get(`/api/bookings/${booking5Id}`)
      .set(auth(tokens[CUSTOMER_2] as string));
    expect(detail.body.data.paymentStatus).toBe("Unpaid");
    expect(detail.body.data.allowedActions.canPay).toBe(true);

    const awaiting = await request(app)
      .get("/api/admin/awaiting-payments")
      .set(auth(tokens[ADMIN_ID] as string));
    expect(awaiting.status).toBe(200);
    expect(awaiting.body.pagination.total).toBe(1);
    expect(awaiting.body.data[0].id).toBe(booking5Id);

    const managerAwaiting = await request(app)
      .get("/api/bookings?awaitingPayment=true")
      .set(auth(tokens[MANAGER_1] as string));
    expect(managerAwaiting.body.pagination.total).toBe(1);
  });

  it("returns role dashboards from MongoDB aggregation pipelines", async () => {
    const customerOverview = await request(app)
      .get("/api/analytics/customer/overview")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(customerOverview.status).toBe(200);
    expect(customerOverview.body.data).toMatchObject({
      totalBookings: 1,
      pendingRequests: 0,
      confirmedBookings: 0,
      completedEvents: 1,
      totalAmountPaid: 120_000,
    });
    expect(customerOverview.body.data.recentBookings).toHaveLength(1);

    const managerOverview = await request(app)
      .get("/api/analytics/manager/overview")
      .set(auth(tokens[MANAGER_1] as string));
    expect(managerOverview.status).toBe(200);
    expect(managerOverview.body.data).toMatchObject({
      totalPackages: 2,
      totalBookingRequests: 5,
      completedEvents: 3,
      totalRevenueReceived: 168_000,
      successfulTransactions: 2,
    });
    expect(managerOverview.body.data.awaitingPayment).toEqual({
      count: 1,
      amount: 40_000,
    });
    expect(
      managerOverview.body.data.availablePackages +
        managerOverview.body.data.unavailablePackages
    ).toBe(2);
    expect(managerOverview.body.data.rejectedBookings).toBe(1);
    expect(managerOverview.body.data.transactions).toMatchObject({
      successful: { count: 2, amount: 168_000 },
      pending: { count: 0 },
      failed: { count: 1 },
      refunded: { count: 0 },
    });
    expect(managerOverview.body.data.popularPackages.length).toBeGreaterThan(0);
    expect(managerOverview.body.data.monthlyRevenue).toHaveLength(12);

    const managerDistribution = await request(app)
      .get("/api/analytics/manager/status-distribution")
      .set(auth(tokens[MANAGER_1] as string));
    expect(managerDistribution.status).toBe(200);
    const distribution = Object.fromEntries(
      managerDistribution.body.data.map(
        (point: { status: string; count: number }) => [point.status, point.count]
      )
    );
    expect(distribution).toMatchObject({
      Completed: 3,
      Cancelled: 1,
      Rejected: 1,
    });

    const adminOverview = await request(app)
      .get("/api/analytics/admin/overview")
      .set(auth(tokens[ADMIN_ID] as string));
    expect(adminOverview.status).toBe(200);
    expect(adminOverview.body.data).toMatchObject({
      totalCustomers: 2,
      totalManagers: 2,
      totalAdmins: 1,
      totalPackages: 3,
      totalBookings: 5,
      completedEvents: 3,
      totalRevenueReceived: 168_000,
      successfulTransactions: 2,
    });
    expect(adminOverview.body.data.awaitingPayment).toEqual({
      count: 1,
      amount: 40_000,
    });
    expect(adminOverview.body.data.popularPackages.length).toBeGreaterThan(0);
    expect(adminOverview.body.data.bookingsPerManager[0]).toMatchObject({
      managerId: userIds[MANAGER_1],
      totalBookings: 5,
    });

    const adminRevenue = await request(app)
      .get("/api/analytics/admin/monthly-revenue?months=6")
      .set(auth(tokens[ADMIN_ID] as string));
    expect(adminRevenue.status).toBe(200);
    expect(adminRevenue.body.data).toHaveLength(6);
    expect(
      adminRevenue.body.data.reduce(
        (sum: number, point: { revenue: number }) => sum + point.revenue,
        0
      )
    ).toBe(168_000);

    const adminAwaiting = await request(app)
      .get("/api/analytics/admin/awaiting-payments")
      .set(auth(tokens[ADMIN_ID] as string));
    expect(adminAwaiting.status).toBe(200);
    expect(adminAwaiting.body.data.awaitingPayment.count).toBe(1);

    const forbidden = await request(app)
      .get("/api/analytics/admin/overview")
      .set(auth(tokens[MANAGER_1] as string));
    expect(forbidden.status).toBe(403);
  });
});

describe("manager dashboard workspace APIs", () => {
  it("returns the aggregated manager overview scoped to the authenticated manager", async () => {
    const noAuth = await request(app).get("/api/manager/overview");
    expect(noAuth.status).toBe(401);

    const customerAttempt = await request(app)
      .get("/api/manager/overview")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(customerAttempt.status).toBe(403);

    const overview = await request(app)
      .get("/api/manager/overview?months=6")
      .set(auth(tokens[MANAGER_1] as string));
    expect(overview.status, JSON.stringify(overview.body)).toBe(200);
    const data = overview.body.data;
    expect(data).toMatchObject({
      totalPackages: 2,
      totalBookingRequests: 5,
      pendingRequests: 0,
      confirmedBookings: 0,
      completedEvents: 3,
      totalRevenueReceived: 168_000,
      successfulTransactions: 2,
    });
    expect(data.awaitingPayment).toEqual({ count: 1, amount: 40_000 });
    expect(data.availablePackages + data.unavailablePackages).toBe(2);
    expect(data.rejectedBookings).toBe(1);
    expect(data.popularPackages.length).toBeGreaterThan(0);
    expect(data.transactions).toMatchObject({
      totalTransactions: 3,
      revenueReceived: 168_000,
      successfulTransactions: 2,
      successful: { count: 2, amount: 168_000 },
      pending: { count: 0 },
      failed: { count: 1 },
      refunded: { count: 0 },
      awaitingPayment: { count: 1, amount: 40_000 },
    });

    const inRange = new URLSearchParams({
      dateFrom: "2000-01-01T00:00:00.000Z",
      dateTo: "2999-12-31T23:59:59.999Z",
    });
    const managerPaymentsInRange = await request(app)
      .get(`/api/payments?${inRange.toString()}`)
      .set(auth(tokens[MANAGER_1] as string));
    expect(managerPaymentsInRange.status).toBe(200);
    expect(managerPaymentsInRange.body.pagination.total).toBe(3);

    const outOfRange = new URLSearchParams({
      dateFrom: "2999-01-01T00:00:00.000Z",
    });
    const managerPaymentsOutOfRange = await request(app)
      .get(`/api/payments?${outOfRange.toString()}`)
      .set(auth(tokens[MANAGER_1] as string));
    expect(managerPaymentsOutOfRange.status).toBe(200);
    expect(managerPaymentsOutOfRange.body.pagination.total).toBe(0);
    expect(data.revenueComparison).toHaveLength(6);
    expect(data.monthlyBookings).toHaveLength(6);
    expect(data.monthlyCompletedEvents).toHaveLength(6);
    expect(data.sparklines.bookings).toHaveLength(6);
    expect(data.sparklines.completedEvents).toHaveLength(6);
    expect(data.sparklines.revenue).toHaveLength(6);
    expect(data.trends.bookings).toHaveProperty("changePercent");
    expect(data.pendingRequestsList).toEqual([]);
    expect(data.upcomingEvents).toEqual([]);
    expect(Array.isArray(data.recentBookings)).toBe(true);

    const otherManager = await request(app)
      .get("/api/manager/overview")
      .set(auth(tokens[MANAGER_2] as string));
    expect(otherManager.status).toBe(200);
    expect(otherManager.body.data).toMatchObject({
      totalPackages: 1,
      totalBookingRequests: 0,
      completedEvents: 0,
      totalRevenueReceived: 0,
      successfulTransactions: 0,
    });
    expect(otherManager.body.data.recentBookings).toEqual([]);
    expect(otherManager.body.data.transactions.totalTransactions).toBe(0);
    expect(otherManager.body.data.transactions.awaitingPayment).toEqual({
      count: 0,
      amount: 0,
    });
  });

  it("filters and sorts only the manager's own packages", async () => {
    const all = await request(app)
      .get("/api/manager/packages")
      .set(auth(tokens[MANAGER_1] as string));
    expect(all.status).toBe(200);
    expect(all.body.pagination.total).toBe(3);

    const managerTwo = await request(app)
      .get("/api/manager/packages")
      .set(auth(tokens[MANAGER_2] as string));
    expect(managerTwo.body.pagination.total).toBe(1);
    expect(managerTwo.body.data[0].name).toBe("Garden Soiree");

    const byCategory = await request(app)
      .get("/api/manager/packages?category=corporate")
      .set(auth(tokens[MANAGER_1] as string));
    expect(byCategory.body.pagination.total).toBe(1);
    expect(byCategory.body.data[0].name).toBe("Corporate Lunch");

    const hidden = await request(app)
      .get("/api/manager/packages?visibility=hidden")
      .set(auth(tokens[MANAGER_1] as string));
    expect(hidden.body.pagination.total).toBe(1);
    expect(hidden.body.data[0].id).toBe(weddingPackageId);

    const published = await request(app)
      .get("/api/manager/packages?status=published")
      .set(auth(tokens[MANAGER_1] as string));
    expect(published.body.pagination.total).toBe(2);

    const archived = await request(app)
      .get("/api/manager/packages?status=archived")
      .set(auth(tokens[MANAGER_1] as string));
    expect(archived.body.pagination.total).toBe(1);

    const byPrice = await request(app)
      .get("/api/manager/packages?sort=price-asc")
      .set(auth(tokens[MANAGER_1] as string));
    expect(
      byPrice.body.data.map((item: { name: string }) => item.name)
    ).toEqual(["Birthday Bash", "Corporate Lunch", "Wedding Feast"]);

    const search = await request(app)
      .get("/api/manager/packages?search=party")
      .set(auth(tokens[MANAGER_1] as string));
    expect(search.body.pagination.total).toBe(1);
    expect(search.body.data[0].name).toBe("Birthday Bash");
  });

  it("supports workflow stages on role-scoped booking lists", async () => {
    const completed = await request(app)
      .get("/api/bookings?stage=completed")
      .set(auth(tokens[MANAGER_1] as string));
    expect(completed.status).toBe(200);
    expect(completed.body.pagination.total).toBe(3);

    const upcoming = await request(app)
      .get("/api/bookings?stage=upcoming")
      .set(auth(tokens[MANAGER_1] as string));
    expect(upcoming.body.pagination.total).toBe(0);

    const multi = await request(app)
      .get("/api/bookings?statuses=Rejected,Cancelled,Pending")
      .set(auth(tokens[MANAGER_1] as string));
    expect(multi.body.pagination.total).toBe(2);

    const otherManager = await request(app)
      .get("/api/bookings?stage=completed")
      .set(auth(tokens[MANAGER_2] as string));
    expect(otherManager.body.pagination.total).toBe(0);
  });
});

describe("admin, profiles, notifications and assistant", () => {
  it("authorizes refund requests but never marks Paid as Refunded without verification", async () => {
    const paid = await collections.transactions().findOne({ status: "Paid" });
    expect(paid).not.toBeNull();

    const customerAttempt = await request(app)
      .post(`/api/admin/transactions/${paid!._id.toHexString()}/refund`)
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ reason: "Customer should not authorize refunds." });
    expect(customerAttempt.status).toBe(403);

    const adminRequest = await request(app)
      .post(`/api/admin/transactions/${paid!._id.toHexString()}/refund`)
      .set(auth(tokens[ADMIN_ID] as string))
      .send({
        reason: "Duplicate gateway charge requires administrative review.",
        gatewayRefundReference: "gateway-ref-123456",
      });
    expect(adminRequest.status).toBe(202);
    expect(adminRequest.body.data.refundStatus).toBe("requested");

    const stored = await collections.transactions().findOne({
      _id: paid!._id,
    });
    expect(stored?.status).toBe("Paid");
    expect(stored?.refundStatus).toBe("requested");

    const duplicate = await request(app)
      .post(`/api/admin/transactions/${paid!._id.toHexString()}/refund`)
      .set(auth(tokens[ADMIN_ID] as string))
      .send({ reason: "Idempotent repeat." });
    expect(duplicate.status).toBe(202);
  });

  it("records and resolves booking issues with admin-only access", async () => {
    const customerReport = await request(app)
      .post(`/api/bookings/${booking1Id}/issues`)
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ type: "payment", description: "The payment attempt needs verification." });
    expect(customerReport.status).toBe(201);

    const adminDetail = await request(app)
      .get(`/api/admin/bookings/${booking1Id}`)
      .set(auth(tokens[ADMIN_ID] as string));
    expect(adminDetail.status).toBe(200);
    expect(adminDetail.body.data.issues).toHaveLength(1);

    const forbiddenAdminCreate = await request(app)
      .post(`/api/admin/bookings/${booking1Id}/issues`)
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ type: "payment", description: "Customer should not use the admin route." });
    expect(forbiddenAdminCreate.status).toBe(403);

    const issueId = adminDetail.body.data.issues[0].id as string;
    const investigating = await request(app)
      .patch(`/api/admin/bookings/${booking1Id}/issues/${issueId}`)
      .set(auth(tokens[ADMIN_ID] as string))
      .send({ status: "investigating" });
    expect(investigating.status).toBe(200);
    expect(investigating.body.data.issues[0].status).toBe("investigating");

    const resolved = await request(app)
      .patch(`/api/admin/bookings/${booking1Id}/issues/${issueId}`)
      .set(auth(tokens[ADMIN_ID] as string))
      .send({
        status: "resolved",
        resolutionNote: "Details verified by the administrator.",
      });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.issues[0]).toMatchObject({
      status: "resolved",
      resolutionNote: "Details verified by the administrator.",
    });

    const auditEntry = await collections
      .auditLogs()
      .findOne({
        targetId: booking1Id,
        action: "booking.issue_updated",
      });
    expect(auditEntry).not.toBeNull();
  });

  it("lets admins manage users and roles safely with audit entries", async () => {
    const listCustomers = await request(app)
      .get("/api/admin/users?role=customer&search=Sara")
      .set(auth(tokens[ADMIN_ID] as string));
    expect(listCustomers.status).toBe(200);
    expect(listCustomers.body.pagination.total).toBe(1);
    expect(listCustomers.body.data[0].email).toBe("sara@caterpro.test");

    const customerForbidden = await request(app)
      .get("/api/admin/users")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(customerForbidden.status).toBe(403);

    const managerForbidden = await request(app)
      .get("/api/admin/users")
      .set(auth(tokens[MANAGER_1] as string));
    expect(managerForbidden.status).toBe(403);

    const selfRoleChange = await request(app)
      .patch(`/api/admin/users/${userIds[ADMIN_ID]}/role`)
      .set(auth(tokens[ADMIN_ID] as string))
      .send({ role: "customer" });
    expect(selfRoleChange.status).toBe(400);

    const invalidRole = await request(app)
      .patch(`/api/admin/users/${userIds[CUSTOMER_2]}/role`)
      .set(auth(tokens[ADMIN_ID] as string))
      .send({ role: "superadmin" });
    expect(invalidRole.status).toBe(422);

    const deactivate = await request(app)
      .patch(`/api/admin/users/${userIds[CUSTOMER_2]}/status`)
      .set(auth(tokens[ADMIN_ID] as string))
      .send({ isActive: false });
    expect(deactivate.status).toBe(200);
    expect(deactivate.body.data.isActive).toBe(false);

    // A deactivated user's still-valid JWT must be rejected by the API.
    const blocked = await request(app)
      .get("/api/bookings")
      .set(auth(tokens[CUSTOMER_2] as string));
    expect(blocked.status).toBe(403);

    const reactivate = await request(app)
      .patch(`/api/admin/users/${userIds[CUSTOMER_2]}/status`)
      .set(auth(tokens[ADMIN_ID] as string))
      .send({ isActive: true });
    expect(reactivate.status).toBe(200);

    const auditEntries = await collections
      .auditLogs()
      .find({ targetId: userIds[CUSTOMER_2] })
      .toArray();
    expect(auditEntries.map((entry) => entry.action)).toEqual(
      expect.arrayContaining(["user.deactivated", "user.activated"])
    );

    const managers = await request(app)
      .get("/api/admin/managers")
      .set(auth(tokens[ADMIN_ID] as string));
    expect(managers.status).toBe(200);
    expect(managers.body.pagination.total).toBe(2);
    const karim = managers.body.data.find(
      (manager: { id: string }) => manager.id === userIds[MANAGER_1]
    );
    expect(karim.stats).toMatchObject({
      totalPackages: 2,
      totalBookings: 5,
      revenue: 168_000,
    });

    const managerDetail = await request(app)
      .get(`/api/admin/managers/${userIds[MANAGER_1]}`)
      .set(auth(tokens[ADMIN_ID] as string));
    expect(managerDetail.status).toBe(200);
    // Includes the archived package so admins can review full history.
    expect(managerDetail.body.data.packages).toHaveLength(3);
    expect(
      managerDetail.body.data.packages.some(
        (pkg: { status: string }) => pkg.status === "archived"
      )
    ).toBe(true);
    expect(managerDetail.body.data.bookings).toHaveLength(5);
  });

  it("updates customer and manager profiles with role-appropriate fields", async () => {
    const customerUpdate = await request(app)
      .patch("/api/profile")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({
        name: "Rahim Updated",
        phone: "01811111111",
        address: "Gulshan, Dhaka",
        businessName: "Should Be Ignored",
      });
    expect(customerUpdate.status).toBe(200);
    expect(customerUpdate.body.data).toMatchObject({
      name: "Rahim Updated",
      phone: "01811111111",
      address: "Gulshan, Dhaka",
      role: "customer",
      managerProfile: null,
    });

    const managerUpdate = await request(app)
      .patch("/api/profile")
      .set(auth(tokens[MANAGER_1] as string))
      .send({
        businessName: "Karim Fine Catering",
        businessDescription: "Premium wedding and corporate catering since 2012.",
        contactNumber: "01922222222",
        businessAddress: "Banani, Dhaka",
      });
    expect(managerUpdate.status).toBe(200);
    expect(managerUpdate.body.data.managerProfile).toMatchObject({
      businessName: "Karim Fine Catering",
      contactNumber: "01922222222",
    });

    // Public package cards reflect the updated business name.
    const packageDetail = await request(app).get(
      `/api/packages/${corporatePackageId}`
    );
    expect(packageDetail.body.data.manager.name).toBe("Karim Fine Catering");

    const onePixelPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const managerImages = await request(app)
      .patch("/api/profile")
      .set(auth(tokens[MANAGER_1] as string))
      .send({
        businessImage: onePixelPng,
        image: onePixelPng,
        businessName: "Karim Fine Catering",
      });
    expect(managerImages.status, JSON.stringify(managerImages.body)).toBe(200);
    expect(managerImages.body.data.managerProfile.image).toBe(onePixelPng);
    expect(managerImages.body.data.image).toBe(onePixelPng);

    const unsafeBusinessImage = await request(app)
      .patch("/api/profile")
      .set(auth(tokens[MANAGER_1] as string))
      .send({ businessImage: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" });
    expect(unsafeBusinessImage.status).toBe(422);

    const invalid = await request(app)
      .patch("/api/profile")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ name: "X" });
    expect(invalid.status).toBe(422);
  });

  it("serves and updates the admin's own profile without exposing or changing protected fields", async () => {
    const adminToken = tokens[ADMIN_ID] as string;
    const onePixelPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    const initial = await request(app)
      .get("/api/admin/profile")
      .set(auth(adminToken));
    expect(initial.status, JSON.stringify(initial.body)).toBe(200);
    expect(initial.body.data).toMatchObject({
      id: userIds[ADMIN_ID],
      name: "Amina Admin",
      email: "admin@caterpro.test",
      role: "admin",
      isActive: true,
    });
    expect(initial.body.data.createdAt).toBeTruthy();
    expect(initial.body.data.updatedAt).toBeTruthy();
    expect(initial.body.data.lastLoginAt).toBeNull();
    expect(initial.body.data.recentActivity).toEqual([]);
    expect(initial.body.data).not.toHaveProperty("password");
    expect(initial.body.data).not.toHaveProperty("passwordHash");
    expect(initial.body.data).not.toHaveProperty("token");

    const customerRead = await request(app)
      .get("/api/admin/profile")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(customerRead.status).toBe(403);

    const customerWrite = await request(app)
      .patch("/api/admin/profile")
      .set(auth(tokens[CUSTOMER_1] as string))
      .send({ name: "Not Allowed" });
    expect(customerWrite.status).toBe(403);

    const updated = await request(app)
      .patch("/api/admin/profile")
      .set(auth(adminToken))
      .send({
        name: "Amina Rahman",
        phone: "+880 1711-000000",
        address: "Gulshan 2, Dhaka",
        image: onePixelPng,
        // Protected fields must be ignored, never applied.
        role: "customer",
        isActive: false,
        id: userIds[CUSTOMER_1],
        email: "attacker@example.com",
      });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data).toMatchObject({
      id: userIds[ADMIN_ID],
      name: "Amina Rahman",
      email: "admin@caterpro.test",
      role: "admin",
      isActive: true,
      phone: "+880 1711-000000",
      address: "Gulshan 2, Dhaka",
      image: onePixelPng,
    });
    expect(updated.body.data.recentActivity[0]).toMatchObject({
      action: "profile.updated",
      fields: ["name", "image", "phone", "address"],
    });

    const stored = await collections
      .users()
      .findOne({ _id: new ObjectId(userIds[ADMIN_ID]) });
    expect(stored).toMatchObject({
      name: "Amina Rahman",
      email: "admin@caterpro.test",
      role: "admin",
      isActive: true,
      image: onePixelPng,
    });

    // Hosted image URLs remain supported alongside inline avatars.
    const urlImage = await request(app)
      .patch("/api/admin/profile")
      .set(auth(adminToken))
      .send({ image: "/images/admin-avatar.png" });
    expect(urlImage.status).toBe(200);
    expect(urlImage.body.data.image).toBe("/images/admin-avatar.png");

    const invalidImages = [
      "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+",
      `data:image/png;base64,${Buffer.from("not really a png").toString("base64")}`,
      // Degenerate payloads that only carry the leading magic bytes.
      `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64")}`,
      `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString("base64")}`,
      `data:image/webp;base64,${Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ").toString("base64")}`,
      `data:image/png;base64,${"A".repeat(430_000)}`,
      "javascript:alert(1)",
    ];
    for (const image of invalidImages) {
      const rejected = await request(app)
        .patch("/api/admin/profile")
        .set(auth(adminToken))
        .send({ image });
      expect(rejected.status, image.slice(0, 40)).toBe(422);
    }

    // Invalid attempts must not have altered the stored profile.
    const afterRejected = await request(app)
      .get("/api/admin/profile")
      .set(auth(adminToken));
    expect(afterRejected.body.data.image).toBe("/images/admin-avatar.png");
    expect(afterRejected.body.data.name).toBe("Amina Rahman");

    // Last sign-in is read from the newest BetterAuth session, when present.
    const { getDb } = await import("../src/db/mongo.js");
    const loginAt = new Date();
    await getDb().collection("session").insertOne({
      userId: userIds[ADMIN_ID],
      token: "test-admin-session",
      createdAt: loginAt,
      updatedAt: loginAt,
      expiresAt: new Date(loginAt.getTime() + 3_600_000),
    });

    const withLogin = await request(app)
      .get("/api/admin/profile")
      .set(auth(adminToken));
    expect(withLogin.body.data.lastLoginAt).toBe(loginAt.toISOString());
  });

  it("delivers notifications and lets users mark them read", async () => {
    const list = await request(app)
      .get("/api/notifications")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(list.status).toBe(200);
    expect(list.body.unreadCount).toBeGreaterThan(0);
    const types = list.body.data.map(
      (notification: { type: string }) => notification.type
    );
    expect(types).toEqual(
      expect.arrayContaining([
        "booking_confirmed",
        "event_status",
        "payment_paid",
      ])
    );

    const readAll = await request(app)
      .patch("/api/notifications/read-all")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(readAll.status).toBe(200);
    expect(readAll.body.data.modified).toBeGreaterThan(0);

    const after = await request(app)
      .get("/api/notifications")
      .set(auth(tokens[CUSTOMER_1] as string));
    expect(after.body.unreadCount).toBe(0);
  });

  it("handles assistant errors gracefully when no AI key is configured", async () => {
    const notConfigured = await request(app)
      .post("/api/assistant/chat")
      .send({
        messages: [
          {
            role: "user",
            content:
              "I am organizing a birthday party for 80 guests with a budget of 40,000 BDT.",
          },
        ],
      });
    expect(notConfigured.status).toBe(503);
    expect(notConfigured.body.error.code).toBe("SERVICE_UNAVAILABLE");

    const invalid = await request(app)
      .post("/api/assistant/chat")
      .send({ messages: [] });
    expect(invalid.status).toBe(422);
  });
});

describe("BetterAuth role compatibility", () => {
  it("recognises BetterAuth's catering_manager role and persists it on promotion", async () => {
    const _id = new ObjectId();
    const now = new Date();

    await collections.users().insertOne({
      _id,
      name: "Client Manager",
      email: "client-manager@caterpro.test",
      emailVerified: true,
      role: "catering_manager",
      image: null,
      phone: "01700000000",
      address: "Dhaka",
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });

    try {
      const wrongAudience = await signToken(_id.toHexString(), {
        audience: "https://untrusted.example.com",
      });
      const rejectedToken = await request(app)
        .get("/api/manager/packages")
        .set(auth(wrongAudience));
      expect(rejectedToken.status).toBe(401);

      const token = await signToken(_id.toHexString());
      const ownArea = await request(app)
        .get("/api/manager/packages")
        .set(auth(token));
      expect(ownArea.status, JSON.stringify(ownArea.body)).toBe(200);

      const promoted = await request(app)
        .patch(`/api/admin/users/${userIds[CUSTOMER_2]}/role`)
        .set(auth(tokens[ADMIN_ID] as string))
        .send({ role: "manager" });
      expect(promoted.status).toBe(200);
      expect(promoted.body.data.role).toBe("manager");

      const stored = await collections
        .users()
        .findOne({ _id: new ObjectId(userIds[CUSTOMER_2]) });
      expect(stored?.role).toBe("catering_manager");

      const managerArea = await request(app)
        .get("/api/manager/packages")
        .set(auth(tokens[CUSTOMER_2] as string));
      expect(managerArea.status).toBe(200);
    } finally {
      await collections.users().deleteOne({ _id });
    }
  });
});

describe("public contact inquiries", () => {
  it("validates, normalizes, and persists inquiries without returning submitted details", async () => {
    const response = await request(app)
      .post("/api/contact")
      .send({
        name: "  Mira   Chowdhury ",
        email: "  Mira@Example.com ",
        phone: "",
        subject: "  Booking   question ",
        message: "  Could you help me?\n  My booking is confirmed. ",
      });

    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body.data).toMatchObject({
      id: expect.any(String),
      receivedAt: expect.any(String),
    });
    expect(response.body.data).not.toHaveProperty("email");
    expect(response.body.data).not.toHaveProperty("message");

    const stored = await collections
      .contactInquiries()
      .findOne({ _id: new ObjectId(response.body.data.id as string) });
    expect(stored).toMatchObject({
      name: "Mira Chowdhury",
      email: "mira@example.com",
      phone: null,
      subject: "Booking question",
      message: "Could you help me?\nMy booking is confirmed.",
    });
  });

  describe("strict payment verification", () => {
    it("rejects mismatched gateway validation and unsigned IPN data", async () => {
      const created = await createBooking(tokens[CUSTOMER_1] as string, {
        packageId: corporatePackageId,
        eventType: "Corporate Workshop",
        guestCount: 60,
      });
      expect(created.status).toBe(201);
      const bookingId = created.body.data.id as string;
      await advanceBooking(bookingId, [
        "accept",
        "Preparation",
        "In Progress",
        "Completed",
      ]);

      const invalidValidationResponses: Array<Record<string, unknown>> = [
        { amount: "48001.00" },
        { tran_id: "" },
        { val_id: "different-validation-id" },
        { currency: "" },
      ];

      for (const override of invalidValidationResponses) {
        const initiation = await request(app)
          .post("/api/payments/initiate")
          .set(auth(tokens[CUSTOMER_1] as string))
          .send({ bookingId });
        expect(initiation.status, JSON.stringify(initiation.body)).toBe(201);

        const transactionId = initiation.body.data.transactionId as string;
        const valId = `val_${transactionId}`;
        validationOverrides.set(valId, override);

        const ipn = await request(app)
          .post("/api/payments/ipn")
          .type("form")
          .send(
            signedIpnPayload({
              tran_id: transactionId,
              val_id: valId,
              status: "VALID",
              amount: "48000.00",
              currency: "BDT",
            })
          );
        validationOverrides.delete(valId);

        expect(ipn.text).toBe("VALID");
        const transaction = await collections
          .transactions()
          .findOne({ transactionId });
        expect(transaction?.status).toBe("Failed");
        const booking = await collections
          .bookings()
          .findOne({ _id: new ObjectId(bookingId) });
        expect(booking?.paymentStatus).toBe("Unpaid");
      }

      const finalInitiation = await request(app)
        .post("/api/payments/initiate")
        .set(auth(tokens[CUSTOMER_1] as string))
        .send({ bookingId });
      expect(finalInitiation.status).toBe(201);
      const transactionId = finalInitiation.body.data.transactionId as string;
      const valId = `val_${transactionId}`;
      const forgedIpn = signedIpnPayload({
        tran_id: transactionId,
        val_id: valId,
        status: "FAILED",
        amount: "48000.00",
        currency: "BDT",
      });
      forgedIpn.verify_sign = "0".repeat(32);

      const rejectedIpn = await request(app)
        .post("/api/payments/ipn")
        .type("form")
        .send(forgedIpn);
      expect(rejectedIpn.status).toBe(200);
      expect(rejectedIpn.text).toBe("FAIL");

      const stillPending = await collections
        .transactions()
        .findOne({ transactionId });
      expect(stillPending?.status).toBe("Pending");
      const bookingAfterForgedIpn = await collections
        .bookings()
        .findOne({ _id: new ObjectId(bookingId) });
      expect(bookingAfterForgedIpn?.paymentStatus).toBe("Pending");
    });
  });

  it("rejects invalid email, phone, and missing required fields", async () => {
    const invalidSubmissions = [
      {
        name: "Mira Chowdhury",
        email: "not-an-email",
        subject: "Booking question",
        message: "I need help with my booking.",
      },
      {
        name: "Mira Chowdhury",
        email: "mira@example.com",
        phone: "not a phone",
        subject: "Booking question",
        message: "I need help with my booking.",
      },
      {
        name: "Mira Chowdhury",
        email: "mira@example.com",
        subject: "",
        message: "I need help with my booking.",
      },
    ];

    for (const submission of invalidSubmissions) {
      const response = await request(app)
        .post("/api/contact")
        .send(submission);
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    }

    expect(await collections.contactInquiries().countDocuments()).toBe(1);
  });
});
