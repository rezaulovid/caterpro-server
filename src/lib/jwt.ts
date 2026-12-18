import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { env } from "../config/env.js";

let remoteJwks: ReturnType<typeof createRemoteJWKSet> | null = null;

function getJwks(): ReturnType<typeof createRemoteJWKSet> {
  if (!remoteJwks) {
    remoteJwks = createRemoteJWKSet(new URL(env.betterAuth.jwksUrl));
  }

  return remoteJwks;
}

/**
 * Verifies a BetterAuth JWT against the auth server's JWKS endpoint.
 *
 * BetterAuth's JWT plugin publishes signing keys at
 * `{BETTER_AUTH_URL}/api/auth/jwks`; the API never needs the signing secret.
 */
export async function verifyAuthToken(token: string): Promise<JWTPayload> {
  const { payload } = await jwtVerify(token, getJwks(), {
    ...(env.betterAuth.issuer ? { issuer: env.betterAuth.issuer } : {}),
    ...(env.betterAuth.audience ? { audience: env.betterAuth.audience } : {}),
  });

  return payload;
}
