#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  generate|check) ;;
  *) echo 'Uso: public-contract.sh generate|check' >&2; exit 2 ;;
esac

bff="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
schema="$(mktemp -d)"
trap 'rm -rf -- "$schema"' EXIT
node "$bff/dist/export-public-openapi.js" "$schema/openapi.json"
options=()
if [[ "$1" == check ]]; then
  options+=(--check)
fi
"$bff/../../infra/openapi/node_modules/.bin/openapi-typescript" "$schema/openapi.json" \
  --output "$bff/../web/src/app/generated/bff-public.ts" "${options[@]}"
