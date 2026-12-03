import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWTPayload,
  SignJWT,
} from "jose";

export const CLIENT_ID = "client_01TEAKAPITEST";
export const ISSUER = `https://api.workos.com/user_management/${CLIENT_ID}`;
export const USER_ID = "user_01TEAKAPITEST";
export const SESSION_ID = "session_01TEAKAPITEST";

/** An AuthKit stand-in: its signing keys, and tokens signed with them. */
export const fakeAuthKit = async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" };
  const keySet = createLocalJWKSet({ keys: [jwk] });
  const sign = (
    claims: JWTPayload = {},
    {
      expiresIn = "5m" as string | null,
      issuer = ISSUER,
      key = privateKey,
    } = {}
  ) => {
    const jwt = new SignJWT({
      sub: USER_ID,
      sid: SESSION_ID,
      email_verified: true,
      ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(issuer)
      .setIssuedAt();
    return (expiresIn ? jwt.setExpirationTime(expiresIn) : jwt).sign(key);
  };
  return { keySet, sign };
};
