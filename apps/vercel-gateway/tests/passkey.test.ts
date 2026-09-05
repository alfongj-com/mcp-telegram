import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { describe, it } from "node:test";
import { createAuthFixture } from "./better-auth-fixture";
import { TEST_PUBLIC_ORIGIN, TEST_SUBJECT } from "./fixtures";

describe("verified passkey authentication", () => {
  for (const userVerified of [false, true]) it(`requires a cryptographically signed UV flag (UV=${userVerified})`, async () => {
    const f = await createAuthFixture();
    try {
      // Synthetic ES256 authenticator; exercises the real upstream signature
      // verifier and our afterVerification hook, not a mocked WebAuthn result.
      const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const jwk = publicKey.export({ format: "jwk" });
      const cose = Buffer.concat([Buffer.from("a5010203262001215820", "hex"), Buffer.from(jwk.x!, "base64url"), Buffer.from("225820", "hex"), Buffer.from(jwk.y!, "base64url")]);
      const credentialID = randomBytes(32).toString("base64url");
      await f.context.adapter.create({ model: "passkey", data: {
        userId: TEST_SUBJECT, credentialID, publicKey: cose.toString("base64"),
        counter: 0, deviceType: "singleDevice", backedUp: false, createdAt: new Date(),
      } });
      const optionsResponse = await f.request("/passkey/generate-authenticate-options");
      assert.equal(optionsResponse.status, 200);
      const cookie = optionsResponse.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
      const options = await optionsResponse.json();
      assert.equal(options.userVerification, "required");
      const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin: TEST_PUBLIC_ORIGIN }));
      const authenticatorData = Buffer.concat([
        createHash("sha256").update(new URL(TEST_PUBLIC_ORIGIN).hostname).digest(),
        Buffer.from([userVerified ? 0x05 : 0x01, 0, 0, 0, 1]),
      ]);
      const signature = sign("sha256", Buffer.concat([authenticatorData, createHash("sha256").update(clientData).digest()]), privateKey);
      const response = await f.browserPost("/passkey/verify-authentication", { response: {
        id: credentialID, rawId: credentialID, type: "public-key", clientExtensionResults: {},
        response: { authenticatorData: authenticatorData.toString("base64url"), clientDataJSON: clientData.toString("base64url"), signature: signature.toString("base64url") },
      } }, cookie);
      const sessions = await f.context.adapter.findMany({ model: "session" });
      assert.equal(response.status, userVerified ? 200 : 401);
      assert.equal(sessions.length, userVerified ? 2 : 1, "failed UV must never create a session");
      if (userVerified) {
        const data = await response.json();
        assert.equal(data.user.id, TEST_SUBJECT);
        assert.equal(data.session.token, undefined);
        assert(response.headers.getSetCookie().some((value) => value.includes("HttpOnly")));
      }
    } finally { f.database.close(); }
  });
});
