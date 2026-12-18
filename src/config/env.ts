import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const booleanFromString = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform(
    (value) => value === true || value === "true" || value === "1"
  );

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(5000),

  MONGODB_URI: z.string().min(1, "MONGODB_URI is required"),
  MONGODB_DB: z.string().min(1).default("caterpro"),

  CLIENT_ORIGIN: z.string().min(1).default("http://localhost:3000"),
  API_PUBLIC_URL: z.string().url().default("http://localhost:5000"),

  BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
  BETTER_AUTH_JWKS_URL: z.string().url().optional(),
  BETTER_AUTH_JWT_ISSUER: z.string().min(1).optional(),
  BETTER_AUTH_JWT_AUDIENCE: z.string().min(1).optional(),

  GEMINI_API_KEY: z.string().min(1).optional(),
  GEMINI_MODEL: z.string().min(1).default("gemini-2.0-flash"),

  SSLCOMMERZ_STORE_ID: z.string().min(1).optional(),
  SSLCOMMERZ_STORE_PASSWORD: z.string().min(1).optional(),
  SSLCOMMERZ_IS_LIVE: booleanFromString,
  PAYMENT_CURRENCY: z.string().min(1).default("BDT"),

  CLIENT_PAYMENT_SUCCESS_URL: z
    .string()
    .url()
    .default("http://localhost:3000/payment/success"),
  CLIENT_PAYMENT_FAIL_URL: z
    .string()
    .url()
    .default("http://localhost:3000/payment/failed"),
  CLIENT_PAYMENT_CANCEL_URL: z
    .string()
    .url()
    .default("http://localhost:3000/payment/cancelled"),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `  - ${issue.path.join(".") || "env"}: ${issue.message}`)
    .join("\n");
  throw new Error(`Invalid environment configuration:\n${issues}`);
}

const raw = parsed.data;

function normaliseOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

export const env = {
  nodeEnv: raw.NODE_ENV,
  isProduction: raw.NODE_ENV === "production",
  port: raw.PORT,

  mongodbUri: raw.MONGODB_URI,
  mongodbDb: raw.MONGODB_DB,

  clientOrigins: raw.CLIENT_ORIGIN.split(",")
    .map(normaliseOrigin)
    .filter(Boolean),
  apiPublicUrl: normaliseOrigin(raw.API_PUBLIC_URL),

  betterAuth: {
    baseUrl: normaliseOrigin(raw.BETTER_AUTH_URL),
    jwksUrl:
      raw.BETTER_AUTH_JWKS_URL ??
      `${normaliseOrigin(raw.BETTER_AUTH_URL)}/api/auth/jwks`,
    issuer: raw.BETTER_AUTH_JWT_ISSUER,
    audience: raw.BETTER_AUTH_JWT_AUDIENCE,
  },

  gemini: {
    apiKey: raw.GEMINI_API_KEY,
    model: raw.GEMINI_MODEL,
    configured: Boolean(raw.GEMINI_API_KEY),
  },

  payment: {
    storeId: raw.SSLCOMMERZ_STORE_ID,
    storePassword: raw.SSLCOMMERZ_STORE_PASSWORD,
    isLive: raw.SSLCOMMERZ_IS_LIVE,
    currency: raw.PAYMENT_CURRENCY,
    configured: Boolean(
      raw.SSLCOMMERZ_STORE_ID && raw.SSLCOMMERZ_STORE_PASSWORD
    ),
    successUrl: raw.CLIENT_PAYMENT_SUCCESS_URL,
    failUrl: raw.CLIENT_PAYMENT_FAIL_URL,
    cancelUrl: raw.CLIENT_PAYMENT_CANCEL_URL,
  },
} as const;
