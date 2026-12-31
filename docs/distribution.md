# Staging and verifying a release

[Stage signed desktop artifacts](../.github/workflows/release.yml) is a manual GitHub Actions workflow. It produces a macOS disk image, a Windows ZIP and a Linux tarball. Each download contains a manifest, its detached Ed25519 signature and the matching archive. Artifacts remain in Actions for seven days. A release owner tests and distributes approved versions separately.

## Configure the signing environment

Use GitHub-hosted disposable runners. Protect `main`, require review of release changes and enable the following safeguards before enrolling credentials.

1. In repository settings, create the **production-signing** environment. Choose selected deployment branches, with exactly one branch named **main** and no tag patterns. Require a trusted reviewer and enable **Prevent self-review**. Disable administrative bypass. Keep signing secrets only in that environment.
2. Enroll the signing identities below. Store the trusted public key in a separately administered directory. Record its fingerprint through an independent channel. Confirm certificate ownership and expiry with the release owner.
3. Choose a new stable `major.minor.patch` version in the package metadata and lockfile. Wait for **Workspace checks** on that exact commit to pass. While its `push` trigger is turned off in `check.yml`, the release workflow has no result to accept, so restore the trigger first. Run the manual workflow from **main**. The workflow checks the latest commit and checks result, then validates environment and branch restrictions. Inability to verify protection stops the job.
4. Before approving the signing jobs, inspect the source revision, package scripts, trusted dependency lockfile, test results and unsigned build provenance. The Windows and Linux jobs use native archive tools. macOS uses the Electron signing helper already in the lockfile.
5. Download each **signed** artifact into a dedicated directory. Keep its three files together. Discard the intermediate unsigned builds after testing. Exercise launch, upgrade, downgrade and profile isolation on each supported host before distribution.

| Setting | Type | Use |
| --- | --- | --- |
| `RELEASE_PRIVATE_KEY` | Secret | Dedicated Ed25519 private key in PKCS#8 PEM format for signing the exact manifest bytes |
| `RELEASE_PUBLIC_SHA256` | Variable | Lowercase SHA-256 of the corresponding public key in SPKI DER form |
| `MAC_P12_BASE64`, `MAC_P12_PASSWORD` | Secrets | Developer ID Application identity, base64-encoded PKCS#12 and its password |
| `MAC_IDENTITY` | Variable | Exact Developer ID Application certificate name, including the team identifier |
| `NOTARY_KEY_BASE64` | Secret | Base64-encoded App Store Connect API private key |
| `NOTARY_KEY_ID`, `NOTARY_ISSUER` | Variables | App Store Connect key ID and issuer |
| `WINDOWS_PFX_BASE64`, `WINDOWS_PFX_PASSWORD` | Secrets | Base64-encoded Authenticode certificate and private key in PFX form, plus its password |
| `WINDOWS_THUMBPRINT` | Variable | Expected 40-character certificate thumbprint for selecting the Windows signing identity |

The workflow needs an account and plan that support protected environments and the API reads used by its preflight. The Windows path supports an exportable certificate where organization policy allows it. Hardware-backed identities require a separate organizational signing integration. The macOS path signs the app with hardened runtime and JIT support, submits the app and disk image to Apple, staples the tickets and verifies them. Windows signs and timestamps the executable. Linux uses the signed archive manifest. On every platform the signed SHA-256 digest covers the complete archive.

## Check for updates and verify downloads

Run Node 24 from a trusted checkout corresponding to your currently installed version. The tool uses that checkout's package metadata and Node's platform and CPU architecture. Supply a trusted public key in SPKI PEM format stored separately from the download. Obtain it directly from your organization. A key supplied by the same unverified download cannot establish publisher identity.

```sh
node scripts/release.mjs check /incoming/manifest.json /trusted/release-public.pem
node scripts/release.mjs verify /incoming/manifest.json /trusted/release-public.pem
```

**check** verifies the manifest signature and compares versions without opening the archive. **verify** additionally checks the archive name, size and SHA-256. Both run locally, never contact a server and reject a downgrade. These checks neither install software nor confirm that this is the latest available version. A signed manifest can be replayed. Compare the revision against your approved release record and replace revoked public keys before relying on the result.

The verifier accepts only stable versions, Linux, macOS or Windows builds for x64 or arm64, regular files, manifest and public key sizes up to 4 KiB each, and archives up to 2 GiB. It does not follow a final file symlink. Use a private directory that other users cannot change. Verify immediately before opening a package. Also check Gatekeeper or Windows publisher and timestamp information as appropriate.

## Roll back safely

1. Stop the app and affected processes. Back up the private profile, approved archive, manifest and signature before any upgrade. Record the previous version and revision. Keep backups private and test restoring them separately.
2. With the verifier from the currently installed version, verify the exact approved older version, replacing `0.1.0` in the example.

   ```sh
   node scripts/release.mjs rollback /rollback/manifest.json /trusted/release-public.pem 0.1.0
   ```

3. Require successful signature, platform, architecture, version and digest checks. Check the revision against the approved rollback record. Install into a clean directory using your organization's deployment tool. Keep the newer data backup separate. Use a compatible profile backup or a fresh profile, then rebuild disposable indexes.
4. Launch a smoke check on a disposable checkout. Verify source navigation, search and review before restoring access to production projects.

The rollback command verifies the selected archive only. No application files, databases or profiles are changed by this tool. Run `node --test scripts/release.test.mjs` for the isolated verification and tampering checks.
