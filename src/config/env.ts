import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const booleanFromString = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform(
    (value) => value === true || value === "true" || value === "1"
  );

/** Treats blank env values (e.g. `GEMINI_API_KEY=` in `.env`) as unset. */
const blankToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const optionalSecret = z.preprocess(
  blankToUndefined,
  z.string().min(1).optional()
);

const optionalUrl = z.preprocess(
  blankToUndefined,
  z.string().url().optional()
);

/**
 * `.env` files in this project ship with literal placeholder values for
 * optional integrations. Treating them as real secrets makes the app send
 * invalid credentials to SSLCommerz instead of reporting that payments are not
 * configured yet.
 */
function isPlaceholderCredential(value: string | undefined): boolean {
  if (!value) return true;
  const normalized = value.trim().toLowerCase();
  return (
    !normalized ||
    /^your[_-]/.test(normalized) ||
    /^replace[_-]?me/.test(normalized) ||
    /^changeme$/.test(normalized) ||
    /^placeholder$/.test(normalized) ||
    /^todo$/.test(normalized)
  );
}

function configuredSecret(value: string | undefined): string | undefined {
  return isPlaceholderCredential(value) ? undefined : value;
}

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(5000),

  MONGODB_URI: z.string().min(1, "MONGODB_URI is required"),
  MONGODB_DB: z.string().min(1).default("caterpro"),

  CLIENT_ORIGIN: z.preprocess(
    blankToUndefined,
    z.string().min(1).optional()
  ),
  CLIENT_URL: z.preprocess(blankToUndefined, z.string().min(1).optional()),
  API_PUBLIC_URL: optionalUrl,
  API_BASE_URL: optionalUrl,

  BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
  BETTER_AUTH_JWKS_URL: optionalUrl,
  BETTER_AUTH_JWT_ISSUER: optionalSecret,
  BETTER_AUTH_JWT_AUDIENCE: optionalSecret,

  GEMINI_API_KEY: optionalSecret,
  GEMINI_MODEL: z.string().min(1).default("gemini-2.0-flash"),

  SSLCOMMERZ_STORE_ID: optionalSecret,
  SSLCOMMERZ_STORE_PASSWORD: optionalSecret,
  SSLCOMMERZ_IS_LIVE: booleanFromString,
  /** Optional override for the gateway origin (sandbox/proxy/testing). */
  SSLCOMMERZ_BASE_URL: optionalUrl,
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

  // Optional SMTP integration for transactional booking/payment emails.
  // Credentials stay server-side; emails are silently skipped when unset.
  EMAIL_SMTP_HOST: optionalSecret,
  EMAIL_SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  EMAIL_SMTP_SECURE: booleanFromString,
  EMAIL_SMTP_USER: optionalSecret,
  EMAIL_SMTP_PASSWORD: optionalSecret,
  EMAIL_FROM: optionalSecret,
  EMAIL_FROM_NAME: z.string().trim().min(1).default("CaterPro"),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `  - ${issue.path.join(".") || "env"}: ${issue.message}`)
    .join("\n");
  throw new Error(`Invalid environment configuration:\n${issues}`);
}

const raw = parsed.data;
const clientOrigin =
  raw.CLIENT_ORIGIN ?? raw.CLIENT_URL ?? "http://localhost:3000";
const apiPublicUrl =
  raw.API_PUBLIC_URL ?? raw.API_BASE_URL ?? "http://localhost:5000";

function normaliseOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

export const env = {
  nodeEnv: raw.NODE_ENV,
  isProduction: raw.NODE_ENV === "production",
  port: raw.PORT,

  mongodbUri: raw.MONGODB_URI,
  mongodbDb: raw.MONGODB_DB,

  clientOrigins: clientOrigin.split(",")
    .map(normaliseOrigin)
    .filter(Boolean),
  apiPublicUrl: normaliseOrigin(apiPublicUrl),

  betterAuth: {
    baseUrl: normaliseOrigin(raw.BETTER_AUTH_URL),
    jwksUrl:
      raw.BETTER_AUTH_JWKS_URL ??
      `${normaliseOrigin(raw.BETTER_AUTH_URL)}/api/auth/jwks`,
    // BetterAuth's JWT plugin defaults both claims to its BASE_URL.
    issuer:
      raw.BETTER_AUTH_JWT_ISSUER ?? normaliseOrigin(raw.BETTER_AUTH_URL),
    audience:
      raw.BETTER_AUTH_JWT_AUDIENCE ?? normaliseOrigin(raw.BETTER_AUTH_URL),
  },

  gemini: {
    apiKey: raw.GEMINI_API_KEY,
    model: raw.GEMINI_MODEL,
    configured: Boolean(raw.GEMINI_API_KEY),
  },

  payment: {
    storeId: configuredSecret(raw.SSLCOMMERZ_STORE_ID),
    storePassword: configuredSecret(raw.SSLCOMMERZ_STORE_PASSWORD),
    isLive: raw.SSLCOMMERZ_IS_LIVE,
    gatewayBaseUrl: raw.SSLCOMMERZ_BASE_URL
      ? normaliseOrigin(raw.SSLCOMMERZ_BASE_URL)
      : undefined,
    currency: raw.PAYMENT_CURRENCY,
    configured: Boolean(
      configuredSecret(raw.SSLCOMMERZ_STORE_ID) &&
        configuredSecret(raw.SSLCOMMERZ_STORE_PASSWORD)
    ),
    successUrl: raw.CLIENT_PAYMENT_SUCCESS_URL,
    failUrl: raw.CLIENT_PAYMENT_FAIL_URL,
    cancelUrl: raw.CLIENT_PAYMENT_CANCEL_URL,
  },

  email: {
    host: configuredSecret(raw.EMAIL_SMTP_HOST),
    port: raw.EMAIL_SMTP_PORT,
    secure: raw.EMAIL_SMTP_SECURE === true,
    user: configuredSecret(raw.EMAIL_SMTP_USER),
    password: configuredSecret(raw.EMAIL_SMTP_PASSWORD),
    from: configuredSecret(raw.EMAIL_FROM) ?? configuredSecret(raw.EMAIL_SMTP_USER),
    fromName: raw.EMAIL_FROM_NAME,
    configured: Boolean(configuredSecret(raw.EMAIL_SMTP_HOST)),
  },
} as const;
