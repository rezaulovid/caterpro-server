import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("environment variable compatibility", () => {
  it("uses legacy client and API URL names when canonical names are unset", async () => {
    vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:27017");
    vi.stubEnv("CLIENT_ORIGIN", "");
    vi.stubEnv("CLIENT_URL", "https://client.example");
    vi.stubEnv("API_PUBLIC_URL", "");
    vi.stubEnv("API_BASE_URL", "https://api.example/");

    const { env } = await import("../src/config/env.js");

    expect(env.clientOrigins).toEqual(["https://client.example"]);
    expect(env.apiPublicUrl).toBe("https://api.example");
  });

  it("treats placeholder SSLCommerz credentials as unconfigured", async () => {
    vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:27017");
    vi.stubEnv("SSLCOMMERZ_STORE_ID", "your_sandbox_store_id");
    vi.stubEnv("SSLCOMMERZ_STORE_PASSWORD", "your_sandbox_store_password");

    const { env } = await import("../src/config/env.js");

    expect(env.payment.configured).toBe(false);
    expect(env.payment.storeId).toBeUndefined();
    expect(env.payment.storePassword).toBeUndefined();
  });
});
