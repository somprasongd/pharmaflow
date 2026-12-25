#!/bin/sh
# Runs the draft on two empty databases at the same time: run.sh <name of a container with PostgreSQL 19>
set -eu
cd "$(dirname "$0")"
box=$1
sql() { docker exec -i -e PGOPTIONS='-c client_min_messages=warning -c statement_timeout=60s' "$box" psql -qX -v ON_ERROR_STOP=1 -U postgres -d "$1"; }
echo "do \$\$ begin if to_regrole('pharmaflow_app') is null then create role pharmaflow_app; end if; end \$\$;" | sql postgres
one() {
  printf 'drop database if exists %s;\ncreate database %s;\n' "$1" "$1" | sql postgres
  {
    echo 'create table public.goose_db_version ();'
    for f in ../../db/migrations/*.sql; do sed '/^-- +goose Down/,$d' "$f"; done
    cat 1-items.sql 2-content.sql 3-release.sql test-helpers.sql "$2" test-result.sql
  } | sql "$1"
}
one spike03_rules test.sql & rules=$!
one spike03_size test-size.sql & size=$!
bad=0
wait $rules || bad=1
wait $size || bad=1
exit $bad
