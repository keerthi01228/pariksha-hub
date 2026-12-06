#!/bin/sh
# Creates one database and one login role per service. A service role can connect ONLY to its own database
# (CONNECT is revoked from PUBLIC), which enforces "no service reads another's database" (ARC-02) at the database.
# `oracle_ro` is a read-only test oracle used by the scenario runner in non-production profiles; it is not a service.
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<SQL
create role candidate_svc  login password '${CANDIDATE_DB_PASSWORD}';
create role examops_svc    login password '${EXAMOPS_DB_PASSWORD}';
create role evaluation_svc login password '${EVALUATION_DB_PASSWORD}';
create role oracle_ro      login password '${ORACLE_DB_PASSWORD}';
create database candidate_db  owner candidate_svc;
create database examops_db    owner examops_svc;
create database evaluation_db owner evaluation_svc;
revoke connect on database candidate_db, examops_db, evaluation_db from public;
grant connect on database candidate_db, examops_db, evaluation_db to oracle_ro;
SQL
for svc in candidate examops evaluation; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "${svc}_db" <<SQL
alter default privileges for role ${svc}_svc in schema public grant select on tables to oracle_ro;
SQL
done
