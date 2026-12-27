#!/bin/bash
# Run only on an ephemeral GitHub-hosted macOS runner after environment approval.
set -euo pipefail
umask 077
[[ "$GITHUB_REF" == refs/heads/main && "$GITHUB_REF_PROTECTED" == true ]]
[[ "$MAC_IDENTITY" == 'Developer ID Application: '* ]]
: "${NOTARY_KEY_ID:?}" "${NOTARY_ISSUER:?}" "${MAC_P12_PASSWORD:?}"
staging=$(mktemp -d "$RUNNER_TEMP/ygg-release.XXXXXX")
export KEYCHAIN="$staging/build.keychain-db"
cleanup() {
  security delete-keychain "$KEYCHAIN" >/dev/null 2>&1 || true
  rm -rf -- "$staging"
}
trap cleanup EXIT
password=$(openssl rand -hex 32)
printf '%s' "$MAC_P12_BASE64" | base64 -D > "$staging/signing.p12"
printf '%s' "$NOTARY_KEY_BASE64" | base64 -D > "$staging/AuthKey.p8"
unset MAC_P12_BASE64 NOTARY_KEY_BASE64
security create-keychain -p "$password" "$KEYCHAIN"
security set-keychain-settings -lut 3600 "$KEYCHAIN"
security unlock-keychain -p "$password" "$KEYCHAIN"
security import "$staging/signing.p12" -k "$KEYCHAIN" -P "$MAC_P12_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$KEYCHAIN" >/dev/null
unset MAC_P12_PASSWORD password
rm -f "$staging/signing.p12"
export APP="$DESKTOP/Yggdrasil.app"
export ENTITLEMENTS="$staging/runtime.plist"
cat > "$ENTITLEMENTS" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>
PLIST
node --input-type=module <<'JS'
import { sign } from '@electron/osx-sign';
const { APP, KEYCHAIN, MAC_IDENTITY, ENTITLEMENTS } = process.env;
await sign({
  app: APP, identity: MAC_IDENTITY, keychain: KEYCHAIN, platform: 'darwin',
  preAutoEntitlements: false, preEmbedProvisioningProfile: false,
  optionsForFile: () => ({ entitlements: ENTITLEMENTS, hardenedRuntime: true })
});
JS
codesign --verify --deep --strict "$APP"
notarize() {
  xcrun notarytool submit "$1" --key "$staging/AuthKey.p8" --key-id "$NOTARY_KEY_ID" \
    --issuer "$NOTARY_ISSUER" --wait --output-format json | jq -e '.status == "Accepted"'
  xcrun stapler staple "$2"
  xcrun stapler validate "$2"
}
ditto -c -k --keepParent "$APP" "$staging/app.zip"
notarize "$staging/app.zip" "$APP"
spctl --assess --type execute "$APP"
ln -s /Applications "$DESKTOP/Applications"
hdiutil create -volname Yggdrasil -srcfolder "$DESKTOP" -format UDZO "$ARCHIVE"
codesign --timestamp --keychain "$KEYCHAIN" --sign "$MAC_IDENTITY" "$ARCHIVE"
codesign --verify --strict "$ARCHIVE"
notarize "$ARCHIVE" "$ARCHIVE"
