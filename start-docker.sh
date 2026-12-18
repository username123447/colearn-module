#!/bin/sh
set -eu
cd "$(dirname "$0")"
if ! docker compose version >/dev/null 2>&1; then
  echo 'Для запуска нужны Docker и Docker Compose v2.' >&2
  exit 1
fi
docker info >/dev/null
if [ ! -e .env ]; then
  umask 077
  password=$(openssl rand -hex 32)
  (set -C; printf 'DB_PASSWORD=%s\n' "$password" > .env)
fi
docker compose config --quiet
docker compose up --build -d --wait
docker compose ps
