#!/bin/sh
set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

log() { echo "${GREEN}[INFO]${NC} $1"; }
log_warn() { echo "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo "${RED}[ERROR]${NC} $1"; }

# Fail fast on missing required config. DATABASE_URL is the only var the app
# reads (backend/prisma/schema.prisma); without it the wait-loop below would
# burn ~2 minutes before failing with a vague Prisma connection error.
if [ -z "${DATABASE_URL:-}" ]; then
    log_error "DATABASE_URL is not set. Cannot connect to the database. Set it (e.g. postgresql://user:pass@db:5432/assopos) and restart."
    exit 1
fi

# Prisma's DATABASE_URL carries driver-specific query params (connection_limit,
# pool_timeout) that libpq rejects; psql needs the bare connection URI.
PSQL_URL="${DATABASE_URL%%\?*}"

# Function to check and resolve failed migrations
resolve_failed_migrations() {
    log "Checking for failed migrations..."

    # Get list of failed migrations from _prisma_migrations table.
    # psql is used because `prisma db execute` never prints query results.
    # Output is empty when the table doesn't exist yet (fresh install) or on
    # connection failure - both mean "nothing to resolve".
    FAILED_MIGRATIONS=$(psql "$PSQL_URL" -tA -c 'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NULL AND started_at IS NOT NULL;' 2>/dev/null || echo "")

    if [ -n "$FAILED_MIGRATIONS" ]; then
        log_warn "Found failed migrations:"
        echo "$FAILED_MIGRATIONS"

        # Mark failed migrations as rolled back by deleting them from the table
        # This allows Prisma to retry them
        log_warn "Marking failed migrations as rolled back..."

        # The direct `if` guard (instead of checking $? afterwards) keeps
        # set -e from aborting the script on a failed DELETE
        if psql "$PSQL_URL" -c 'DELETE FROM "_prisma_migrations" WHERE finished_at IS NULL AND started_at IS NOT NULL;' 2>/dev/null; then
            log "Failed migrations have been marked as rolled back"
        else
            log_error "Failed to resolve failed migrations"
            return 1
        fi
    else
        log "No failed migrations found"
    fi

    return 0
}

# Function to run migrations with proper error handling
run_migrations() {
    log "Running database migrations..."

    # First, resolve any failed migrations from previous attempts.
    # Guarded so a cleanup failure warns and continues instead of letting
    # set -e abort the script before the migrate guard below.
    if ! resolve_failed_migrations; then
        log_warn "Continuing despite failed-migration cleanup failure"
    fi

    # Run migrations. The || capture keeps set -e from aborting here so the
    # exit-code check (and the restart-loop guard) below stays reachable.
    exit_code=0
    /app/node_modules/.bin/prisma migrate deploy 2>&1 || exit_code=$?

    if [ "$exit_code" -ne 0 ]; then
        log_error "Migration failed with exit code: $exit_code"
        log_error "Container will sleep to prevent restart loops. Fix the migration and rebuild."
        sleep infinity
    fi

    log "Migrations completed successfully"
    return 0
}

# Main entrypoint logic
log "Starting backend container..."

# Wait for database to be ready
log "Waiting for database..."
max_attempts=60
attempt=0
while [ $attempt -lt $max_attempts ]; do
    if echo "SELECT 1" | /app/node_modules/.bin/prisma db execute --stdin > /dev/null 2>&1; then
        log "Database is ready"
        break
    fi
    attempt=$((attempt + 1))
    log "Database not ready, waiting... (attempt $attempt/$max_attempts)"
    sleep 2
done

if [ $attempt -ge $max_attempts ]; then
    log_error "Database did not become ready in time"
    exit 1
fi

# Run migrations
run_migrations

# Run database seeding. The seed is a single-tenant demo catalogue hard-wired to
# tenant 1: never run it in cloud mode (it populated prod's "Legacy" tenant on
# the 2026-11-23 deploy because the entrypoint ran it on every start).
if [ "${CLOUD_MODE:-}" = "1" ]; then
    log "CLOUD_MODE=1: skipping demo seed"
elif ! node dist/prisma/seed.js 2>&1; then
    log_warn "Seed failed (this is OK if data already exists)"
else
    log "Seed completed successfully"
fi

# Start the application
log "Starting application..."
exec node dist/index.js
