#!/bin/sh
set -eu

env_file=$1
container=$2
release=$3
files=$(mktemp -d)
trap 'rm -rf "$files"' EXIT

docker cp "$container:/app/apps/web/.next/static/chunks" "$files/"
docker cp "$container:/app/error-source-maps/." "$files/"
docker run --rm --env-file "$env_file" -v "$files:/work:ro" getsentry/sentry-cli:2.58.5 \
  releases files "$release" upload-sourcemaps --no-rewrite --url-prefix '~/_next/static' /work
