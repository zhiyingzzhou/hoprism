import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [, , command, manifestPath] = process.argv;
const path = command === "--verify" ? manifestPath : command;
const expectedArgs = command === "--verify" ? 4 : 3;
if (
  process.argv.length !== expectedArgs ||
  !path ||
  (path.startsWith("-") && command !== "--check")
) {
  throw new Error("Usage: sign-release.mjs --check | [--verify] checksums.txt");
}
const encoded = process.env.HOPRISM_RELEASE_PUBLIC_KEY ?? "";
const raw = Buffer.from(encoded, "base64");
if (raw.length !== 32 || raw.toString("base64") !== encoded) {
  throw new Error("HOPRISM_RELEASE_PUBLIC_KEY must encode exactly 32 bytes in standard Base64");
}
const publicKey = createPublicKey({
  format: "jwk",
  key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
});
if (command === "--verify") {
  if (!verify(null, readFileSync(path), publicKey, readFileSync(`${path}.sig`)))
    throw new Error("Invalid release signature");
} else {
  const pem = process.env.HOPRISM_RELEASE_PRIVATE_KEY;
  if (!pem) throw new Error("HOPRISM_RELEASE_PRIVATE_KEY is required to sign releases");
  const privateKey = createPrivateKey(pem);
  if (privateKey.asymmetricKeyType !== "ed25519" || !createPublicKey(privateKey).equals(publicKey))
    throw new Error("Release key mismatch");
  if (command !== "--check") {
    const manifest = readFileSync(path);
    const signature = sign(null, manifest, privateKey);
    if (!verify(null, manifest, publicKey, signature))
      throw new Error("Release verification failed");
    writeFileSync(`${path}.sig`, signature);
  }
}
