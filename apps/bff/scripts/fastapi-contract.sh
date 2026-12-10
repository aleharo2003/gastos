#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 || ( "$1" != generate && "$1" != check ) ]]; then
  echo 'Uso: fastapi-contract.sh generate|check' >&2
  exit 2
fi

bff="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
schema="$(mktemp -d)"
trap 'rm -rf -- "$schema"' EXIT
(
  cd "$bff/../api"
  "${PYTHON:-python}" -m scripts.check_openapi --export "$schema/openapi.json"
)
options=()
"$bff/../../infra/openapi/node_modules/.bin/openapi-typescript" "$schema/openapi.json" \
  --output "$bff/src/generated/fastapi.ts" "${options[@]}"

if [[ "$1" == check ]]; then
  git --no-pager -C "$bff" diff -- src/generated/fastapi.ts
fi
