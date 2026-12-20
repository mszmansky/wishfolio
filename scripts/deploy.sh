#!/usr/bin/env bash
# Builds and deploys the stack, then publishes the website. Only files that changed are uploaded,
# and only those are cleared from CloudFront's cache.
#
#   ./scripts/deploy.sh --profile default
#
# Optional environment variables:
#   SENDER_EMAIL          SES-verified From address; remembered after the first deploy, else noreply@<APP_DOMAIN>
#   AWS_REGION            default: us-east-2 (use the region where your SES identity is verified)
#   STACK_NAME            default: wishfolio
#   SES_CONFIGURATION_SET optional SES configuration set
#   APP_DOMAIN            custom domain for the website, e.g. wishfolio.org
#   APP_ALT_DOMAIN        optional second domain, e.g. www.wishfolio.org
#   APP_CERT_ARN          ACM certificate (us-east-1) covering those domains
#                         These three are remembered: later deploys reuse the stack's current values.
set -euo pipefail

cd "$(dirname "$0")/.."

PROFILE="${AWS_PROFILE:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --profile) PROFILE="$2"; shift 2 ;;
    --profile=*) PROFILE="${1#*=}"; shift ;;
    *) echo "Unknown option: $1 (usage: ./scripts/deploy.sh --profile NAME)" >&2; exit 1 ;;
  esac
done
if [ -z "$PROFILE" ]; then
  echo "Say which AWS profile to use: ./scripts/deploy.sh --profile default" >&2
  exit 1
fi
export AWS_PROFILE="$PROFILE"

REGION="${AWS_REGION:-us-east-2}"
STACK="${STACK_NAME:-wishfolio}"
SES_CONFIGURATION_SET="${SES_CONFIGURATION_SET:-}"

for cmd in sam aws node npm; do
  command -v "$cmd" >/dev/null || { echo "Missing required tool: $cmd" >&2; exit 1; }
done
if command -v md5sum >/dev/null; then md5() { md5sum "$1" | cut -d' ' -f1; }
else md5() { command md5 -q "$1"; }
fi

echo "==> Installing dependencies and running tests"
(cd backend && npm ci --no-audit --no-fund --loglevel=error) || { echo "npm install failed (see the error above)" >&2; exit 1; }
(cd backend && npm test) > /tmp/wishfolio-tests.log 2>&1 || {
  cat /tmp/wishfolio-tests.log >&2
  echo "Tests failed" >&2
  exit 1
}

echo "==> Building"
# Each function is bundled into one file with esbuild (see Metadata in template.yaml), so the build
# never copies node_modules and needs no cache. Old cache folders from the previous build style
# held thousands of copied files; clear them so they can't slow anything down.
rm -rf .aws-sam/cache .aws-sam/deps
sam build

# Reuse what the stack already has unless given, so a plain redeploy never drops the domain.
current_param() {
  aws cloudformation describe-stacks --profile "$PROFILE" --region "$REGION" --stack-name "$STACK" \
    --query "Stacks[0].Parameters[?ParameterKey=='$1'].ParameterValue" --output text 2>/dev/null | grep -v '^None$' || true
}
APP_DOMAIN="${APP_DOMAIN-$(current_param AppDomain)}"
APP_ALT_DOMAIN="${APP_ALT_DOMAIN-$(current_param AppAltDomain)}"
APP_CERT_ARN="${APP_CERT_ARN-$(current_param AppCertificateArn)}"
if [ -n "$APP_DOMAIN" ] && [ -z "$APP_CERT_ARN" ]; then
  echo "APP_DOMAIN is set but APP_CERT_ARN isn't. Find the certificate with:" >&2
  echo "  aws acm list-certificates --profile $PROFILE --region us-east-1 --query 'CertificateSummaryList[].[DomainName,CertificateArn]' --output table" >&2
  exit 1
fi

SENDER_EMAIL="${SENDER_EMAIL:-$(current_param SenderEmail)}"
SENDER_EMAIL="${SENDER_EMAIL:-${APP_DOMAIN:+noreply@$APP_DOMAIN}}"
if [ -z "$SENDER_EMAIL" ]; then
  echo "Set SENDER_EMAIL to an SES-verified address (or set APP_DOMAIN to send from noreply@<domain>)." >&2
  exit 1
fi

echo "==> Checking SES sender in $REGION"
ses_verified() {
  [ "$(aws sesv2 get-email-identity --profile "$PROFILE" --region "$REGION" --email-identity "$1" \
    --query VerifiedForSendingStatus --output text 2>/dev/null)" = "True" ]
}
if ses_verified "$SENDER_EMAIL"; then SES_IDENTITY="$SENDER_EMAIL"
elif ses_verified "${SENDER_EMAIL#*@}"; then SES_IDENTITY="${SENDER_EMAIL#*@}"
else
  echo "SES can't send from $SENDER_EMAIL in $REGION." >&2
  echo "Verify that address (or its domain) in SES in $REGION, or set AWS_REGION to the region where it's verified." >&2
  exit 1
fi

PARAMS=("SesIdentity=$SES_IDENTITY" "SenderEmail=$SENDER_EMAIL")
if [ -n "$SES_CONFIGURATION_SET" ]; then PARAMS+=("SesConfigurationSet=$SES_CONFIGURATION_SET"); fi
if [ -n "$APP_DOMAIN" ]; then PARAMS+=("AppDomain=$APP_DOMAIN" "AppCertificateArn=$APP_CERT_ARN"); fi
if [ -n "$APP_ALT_DOMAIN" ]; then PARAMS+=("AppAltDomain=$APP_ALT_DOMAIN"); fi

echo "==> Deploying stack $STACK to $REGION"
sam deploy \
  --profile "$PROFILE" \
  --stack-name "$STACK" \
  --region "$REGION" \
  --resolve-s3 \
  --capabilities CAPABILITY_IAM \
  --no-confirm-changeset \
  --no-fail-on-empty-changeset \
  --parameter-overrides "${PARAMS[@]}"

output() {
  aws cloudformation describe-stacks --profile "$PROFILE" --region "$REGION" --stack-name "$STACK" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}
API_URL="$(output ApiUrl)"
APP_URL="$(output AppUrl)"
BUCKET="$(output WebBucketName)"
DIST_ID="$(output DistributionId)"

# config.js is only rewritten when its contents change, so it isn't uploaded every time.
# The website calls the API through its own address (/api), so the sign-in cookie is its own.
NEW_CONFIG="window.APP_CONFIG = {
  apiUrl: '/api',
  region: '${REGION}',
  userPoolId: '$(output UserPoolId)',
  userPoolClientId: '$(output UserPoolClientId)',
};"
if [ ! -f frontend/config.js ] || [ "$(cat frontend/config.js)" != "$NEW_CONFIG" ]; then
  printf '%s\n' "$NEW_CONFIG" > frontend/config.js
fi

echo "==> Publishing website (changed files only)"
# What's in the bucket now: key and MD5 (the ETag of a single-part upload).
REMOTE="$(aws s3api list-objects-v2 --profile "$PROFILE" --region "$REGION" --bucket "$BUCKET" \
  --query 'Contents[].[Key,ETag]' --output text 2>/dev/null | grep -v '^None$' | tr -d '"' || true)"
remote_md5() { printf '%s\n' "$REMOTE" | awk -v k="$1" -F'\t' '$1 == k { print $2; exit }'; }

content_type() {
  case "$1" in
    *.html) echo 'text/html; charset=utf-8' ;; *.css) echo 'text/css; charset=utf-8' ;;
    *.js) echo 'text/javascript; charset=utf-8' ;; *.svg) echo 'image/svg+xml' ;;
    *.png) echo 'image/png' ;; *.jpg|*.jpeg) echo 'image/jpeg' ;; *.ico) echo 'image/x-icon' ;;
    *.json|*.webmanifest) echo 'application/manifest+json' ;; *.txt) echo 'text/plain; charset=utf-8' ;;
    *) echo 'application/octet-stream' ;;
  esac
}

CHANGED=()
LOCAL_KEYS=()
while IFS= read -r -d '' f; do
  key="${f#frontend/}"
  [ "$key" = "config.example.js" ] && continue
  LOCAL_KEYS+=("$key")
  if [ "$(md5 "$f")" != "$(remote_md5 "$key")" ]; then
    aws s3 cp "$f" "s3://$BUCKET/$key" --profile "$PROFILE" --region "$REGION" \
      --content-type "$(content_type "$key")" --cache-control "no-cache" --only-show-errors
    echo "    uploaded $key"
    CHANGED+=("/$key")
  fi
done < <(find frontend -type f ! -name '.DS_Store' -print0 | sort -z)

# Files removed from frontend/ are removed from the bucket too.
if [ -n "$REMOTE" ]; then
  while IFS=$'\t' read -r key _; do
    [ -z "$key" ] && continue
    if ! grep -qxF "$key" <<< "$(printf '%s\n' "${LOCAL_KEYS[@]}")"; then
      aws s3 rm "s3://$BUCKET/$key" --profile "$PROFILE" --region "$REGION" --only-show-errors
      echo "    removed $key"
      CHANGED+=("/$key")
    fi
  done <<< "$REMOTE"
fi

if [ ${#CHANGED[@]} -eq 0 ]; then
  echo "    website unchanged; nothing uploaded"
else
  # index.html is also served for / and every app path (share links), so clear those with it.
  for p in "${CHANGED[@]}"; do [ "$p" = "/index.html" ] && CHANGED+=("/" "/join/*"); done
  if [ ${#CHANGED[@]} -gt 15 ]; then CHANGED=("/*"); fi
  aws cloudfront create-invalidation --profile "$PROFILE" --distribution-id "$DIST_ID" --paths "${CHANGED[@]}" >/dev/null
  echo "    cleared ${#CHANGED[@]} path(s) from the CloudFront cache"
fi

cat <<EOF

Done.
  Website:  $APP_URL
  API:      $API_URL
EOF
