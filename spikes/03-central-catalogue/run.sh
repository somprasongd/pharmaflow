#!/bin/sh
# Runs the draft on an empty database: run.sh <name of a container with PostgreSQL 19>
set -eu
cd "$(dirname "$0")"
box=$1
sql() { docker exec -i -e PGOPTIONS='-c client_min_messages=warning -c statement_timeout=60s' "$box" psql -qX -v ON_ERROR_STOP=1 -U postgres -d "$1"; }
for f in 1-items.sql 2-content.sql test-helpers.sql test.sql test-result.sql; do [ -s "$f" ] || { echo "$f is missing" >&2; exit 1; }; done
n=0
until docker exec "$box" pg_isready -q -h 127.0.0.1 -U postgres; do n=$((n + 1)); [ $n -lt 60 ] || exit 1; sleep 1; done
echo "do \$\$ begin if to_regrole('pharmaflow_app') is null then create role pharmaflow_app; end if; end \$\$;" | sql postgres
printf 'drop database if exists spike03;\ncreate database spike03;\n' | sql postgres
{
  echo 'create table public.goose_db_version ();'
  # The queue is left out: the program makes its tables, not a file, and nothing here uses it. The item tables are left out
  # because 1-items.sql has the draft of them.
  for f in $(ls ../../db/migrations/*.sql | grep -v -e _queue_ -e _first_data -e drugref_items); do sed '/^-- +goose Down/,$d' "$f"; done
  cat 1-items.sql 2-content.sql test-helpers.sql test.sql test-result.sql
} | sql spike03
