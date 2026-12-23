# Release Signing & Maintainer Releases

## Release signing

Set `HOPRISM_RELEASE_PRIVATE_KEY` as a GitHub Actions secret containing a PKCS#8 Ed25519 PEM and `HOPRISM_RELEASE_PUBLIC_KEY` as a repository variable containing the matching 32-byte raw public key in standard Base64. Generate a key pair with Node.js:

```sh
node --input-type=module -e '
import { generateKeyPairSync } from "node:crypto";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
console.log(privateKey.export({ type: "pkcs8", format: "pem" }));
console.log("PUBLIC_KEY_B64=" + publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"));
'
```

Keep the signing key stable across releases. The workflow embeds only the public key and publishes `checksums.txt.sig`. The signed manifest includes archive hashes and executable hashes for each platform. Builds without an embedded key refuse in-app installation.

## Maintainer releases

Configure a repository GitHub App with Contents and Pull requests write access. Set `HOPRISM_RELEASE_APP_CLIENT_ID` as a repository variable and `HOPRISM_RELEASE_APP_PRIVATE_KEY` as a secret. Configure the signing keys above and the Docker Hub secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`.

The release workflow verifies the exact commit's `quality`, `deployment`, `acceptance` and Security Scan jobs. Tag pushes then run the full [browser suites](../../tests/browser/README.md) through the shared CI workflow before packaging.

1. Add the English and Chinese notes in `docs/release-notes/` and run Maintainer Release with `prepare`. Select the target development branch as the base. Reruns use the release branch.
2. Run `rc` with a positive candidate number. Verify the published prerelease and its images, then run `promote` for the same candidate. Review and merge the PR into `main` if the workflow opens one.
3. Fetch `origin/main` and verify the release commit and its CI and Security Scan results. Create an annotated tag with `git tag -a vX.Y.Z <release-sha> -m "Hoprism vX.Y.Z"` and push that tag with `git push origin refs/tags/vX.Y.Z`.
4. Review the draft, signed checksums, deployment ZIP and four platform archives. Publish the stable GitHub release to trigger download verification and Docker tag publication.
5. After the first release, set GHCR package visibility to **Public** under **Package settings -> Change visibility** so users can pull `ghcr.io/zhiyingzzhou/hoprism` without logging in.
