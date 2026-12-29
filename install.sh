#!/usr/bin/env bash

#===============================================================================
# TEV2 Installation Script
# 
# This script automates the installation of the TEV2 application including:
# - Linux distribution detection
# - Docker and Docker Compose installation
# - Interactive environment configuration
# - Container build and deployment
# - Upgrade detection and migration from any prior version
#
# Usage: ./install.sh [OPTIONS]
# Options:
#   -h, --help          Show this help message
#   -n, --non-interactive  Run in non-interactive mode with defaults
#   --skip-docker       Skip Docker installation
#   -v, --verbose       Enable verbose logging
#===============================================================================

# Strict mode for better error handling
set -euo pipefail

# Secret-bearing files (.env) must never be world-readable
umask 077

#===============================================================================
# COLOR DEFINITIONS
#===============================================================================
readonly RED='\033[0;31m'
readonly GREEN='\033[0;32m'
readonly YELLOW='\033[1;33m'
readonly BLUE='\033[0;34m'
readonly MAGENTA='\033[0;35m'
readonly CYAN='\033[0;36m'
readonly WHITE='\033[1;37m'
readonly NC='\033[0m' # No Color
readonly BOLD='\033[1m'

#===============================================================================
# GLOBAL STATE
#===============================================================================
readonly SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly LOG_FILE="${SCRIPT_DIR}/install.log"
readonly BACKUP_DIR="${SCRIPT_DIR}/backups"
readonly MAX_BACKUPS=5
VERBOSE=false
UPGRADE_IN_PROGRESS=false
UPGRADE_PHASE=""
CONTAINER_STARTED_BY_SCRIPT=false

#===============================================================================
# LOGGING FUNCTIONS
#===============================================================================

# Internal: write timestamped line to log file
_log_file() {
    local ts
    ts=$(date '+%Y-%m-%d %H:%M:%S')
    echo "[$ts] $1" >> "$LOG_FILE"
}

print_info() {
    printf '%b\n' "${BLUE}[INFO]${NC} $1"
    _log_file "[INFO] $1"
}

print_success() {
    printf '%b\n' "${GREEN}[SUCCESS]${NC} $1"
    _log_file "[SUCCESS] $1"
}

print_error() {
    printf '%b\n' "${RED}[ERROR]${NC} $1" >&2
    _log_file "[ERROR] $1"
}

print_warning() {
    printf '%b\n' "${YELLOW}[WARNING]${NC} $1"
    _log_file "[WARNING] $1"
}

print_verbose() {
    if [[ "$VERBOSE" == "true" ]]; then
        printf '%b\n' "${MAGENTA}[VERBOSE]${NC} $1"
    fi
    _log_file "[VERBOSE] $1"
}

print_header() {
    printf '\n'
    printf '%b\n' "${CYAN}${BOLD}========================================${NC}"
    printf '%b\n' "${CYAN}${BOLD} $1 ${NC}"
    printf '%b\n' "${CYAN}${BOLD}========================================${NC}"
    printf '\n'
    _log_file "===== $1 ====="
}

print_step() {
    printf '%b\n' "${MAGENTA}[STEP]${NC} ${BOLD}$1${NC}"
    _log_file "[STEP] $1"
}

print_progress() {
    local current=$1
    local total=$2
    local message=$3
    printf '%b\n' "${BLUE}[$current/$total]${NC} $message"
    _log_file "[$current/$total] $message"
}

print_config_summary() {
    printf '\n'
    printf '%b\n' "${WHITE}${BOLD}Configuration Summary:${NC}"
    printf '%b\n' "${WHITE}----------------------------------------${NC}"
    while IFS='=' read -r key value; do
        printf "  ${CYAN}%-25s${NC} %s\n" "$key" "$value"
    done < <(printf '%s\n' "$1" | grep -v '^$')
    printf '%b\n' "${WHITE}----------------------------------------${NC}"
    printf '\n'
}

confirm() {
    local prompt=$1
    local default=${2:-n}
    local response
    
    if [[ "$NON_INTERACTIVE" == "true" ]]; then
        echo "$default"
        return
    fi
    
    if [[ "$default" == "y" ]]; then
        prompt="$prompt [Y/n]: "
    else
        prompt="$prompt [y/N]: "
    fi
    
    read -r -p "$prompt" response
    response=${response:-$default}
    
    [[ "$response" =~ ^[Yy]$ ]]
}

prompt_input() {
    local prompt=$1
    local default=$2
    local is_password=${3:-false}
    local response
    
    if [[ "$NON_INTERACTIVE" == "true" ]]; then
        echo "$default"
        return
    fi
    
    if [[ "$is_password" == "true" ]]; then
        read -r -s -p "$prompt [$default]: " response
        echo ""
        response=${response:-$default}
    else
        read -r -p "$prompt [$default]: " response
        response=${response:-$default}
    fi
    
    echo "$response"
}

validate_port() {
    local port=$1
    if [[ "$port" =~ ^[0-9]+$ ]] && [ "$port" -ge 1 ] && [ "$port" -le 65535 ]; then
        return 0
    else
        return 1
    fi
}

validate_url() {
    local url=$1
    if [[ "$url" =~ ^https?:// ]]; then
        return 0
    else
        return 1
    fi
}

generate_secure_password() {
    openssl rand -base64 24 | tr -d '/+=' | head -c 32
}

generate_jwt_secret() {
    openssl rand -hex 64
}

#===============================================================================
# ENV HELPER: read a value from an .env file (no shell sourcing)
#===============================================================================

env_read() {
    local env_file="$1"
    local key="$2"
    local default="${3:-}"
    
    if [[ ! -f "$env_file" ]]; then
        echo "$default"
        return
    fi
    
    local val
    val=$(grep -E "^${key}=" "$env_file" 2>/dev/null | head -1 | cut -d'=' -f2-)
    if [[ -n "$val" ]]; then
        echo "$val"
    else
        echo "$default"
    fi
}

# Write or update a key=value line in an .env file
env_write() {
    local env_file="$1"
    local key="$2"
    local value="$3"
    
    if [[ ! -f "$env_file" ]]; then
        touch "$env_file"
    fi
    
    if grep -qE "^${key}=" "$env_file" 2>/dev/null; then
        local escaped_value
        escaped_value=$(printf '%s' "$value" | sed 's/[&|\\/]/\\&/g')
        sed -i "s|^${key}=.*|${key}=${escaped_value}|" "$env_file"
    else
        echo "${key}=${value}" >> "$env_file"
    fi
}

#===============================================================================
# VERSION TRACKING FUNCTIONS
#===============================================================================

# Get current installed version
get_installed_version() {
    if [[ -f ".version" ]]; then
        grep "^VERSION=" .version | cut -d'=' -f2
    else
        echo "0.0.0"
    fi
}

# Get new version from VERSION file
get_new_version() {
    if [[ -f "VERSION" ]]; then
        grep "^VERSION=" VERSION | cut -d'=' -f2
    else
        echo "unknown"
    fi
}

# Compare versions (returns 0 if upgrade needed, 1 if same or newer installed)
compare_versions() {
    local current="$1"
    local new="$2"
    
    # If current is 0.0.0, this is a fresh install
    if [[ "$current" == "0.0.0" ]]; then
        return 0
    fi
    
    # If versions are identical, no upgrade needed
    if [[ "$current" == "$new" ]]; then
        return 1
    fi
    
    # Semantic version comparison: split into major.minor.patch
    local cur_major cur_minor cur_patch new_major new_minor new_patch
    IFS='.' read -r cur_major cur_minor cur_patch <<< "$current"
    IFS='.' read -r new_major new_minor new_patch <<< "$new"
    
    # Default missing components to 0
    cur_major=${cur_major:-0}; cur_minor=${cur_minor:-0}; cur_patch=${cur_patch:-0}
    new_major=${new_major:-0}; new_minor=${new_minor:-0}; new_patch=${new_patch:-0}
    
    if [[ $new_major -gt $cur_major ]]; then return 0; fi
    if [[ $new_major -lt $cur_major ]]; then return 1; fi
    if [[ $new_minor -gt $cur_minor ]]; then return 0; fi
    if [[ $new_minor -lt $cur_minor ]]; then return 1; fi
    if [[ $new_patch -gt $cur_patch ]]; then return 0; fi
    return 1
}

# Save installed version, appending to upgrade history
save_installed_version() {
    local version="$1"
    local install_type="${2:-upgrade}"
    local prev_version="${3:-0.0.0}"
    
    # Preserve history lines from existing .version
    local history=""
    if [[ -f ".version" ]]; then
        history=$(grep "^HISTORY=" .version | cut -d'=' -f2- || true)
    fi
    
    local new_entry="${prev_version} -> ${version} ($(date -I))"
    if [[ -n "$history" ]]; then
        history="${history}; ${new_entry}"
    else
        history="$new_entry"
    fi
    
    cat > .version << EOF
VERSION=$version
INSTALL_DATE=$(date -I)
INSTALL_TYPE=$install_type
HISTORY=$history
EOF
    
    print_verbose "Saved version: $version (type: $install_type)"
    print_verbose "Upgrade history: $history"
}

#===============================================================================
# INSTALLATION DETECTION
#===============================================================================

# Detect whether TEV2 was previously installed, even before .version existed
detect_previous_installation() {
    local signals=0
    local detection_log=""
    
    # Signal 1: .version file exists
    if [[ -f ".version" ]]; then
        detection_log+="  .version file found\n"
        signals=$((signals + 1))
    fi
    
    # Signal 2: .env file exists with TEV2-specific keys
    if [[ -f ".env" ]]; then
        if grep -qE "^POSTGRES_DB=|^JWT_SECRET=|^URL=" .env 2>/dev/null; then
            detection_log+="  .env file with TEV2 configuration found\n"
            signals=$((signals + 1))
        fi
    fi
    
    # Signal 3: Docker containers from a previous run exist (running or stopped)
    if command -v docker &>/dev/null; then
        if docker ps -a --format '{{.Names}}' 2>/dev/null | grep -qE '(assopos|bar_pos)_(backend|frontend|nginx|backend_db)'; then
            detection_log+="  Existing TEV2 Docker containers detected\n"
            signals=$((signals + 1))
        fi
    fi
    
    # Signal 4: Docker volume exists
    if command -v docker &>/dev/null; then
        if docker volume ls --format '{{.Name}}' 2>/dev/null | grep -q 'assopos_postgres_data\|postgres_data\|assopos'; then
            detection_log+="  Existing Docker data volumes detected\n"
            signals=$((signals + 1))
        fi
    fi
    
    # Signal 5: backups directory exists with files
    if [[ -d "$BACKUP_DIR" ]] && compgen -G "${BACKUP_DIR}/*.sql" >/dev/null 2>&1; then
        detection_log+="  Existing database backups found\n"
        signals=$((signals + 1))
    fi
    
    if [[ $signals -ge 2 ]]; then
        print_info "Previous installation detected ($signals signals):"
        printf '%b\n' "$detection_log"
        return 0  # Previous installation found
    fi
    
    return 1  # No previous installation
}

# Determine the installed version even if .version is missing
# Returns the best guess of the installed version
detect_installed_version() {
    local version
    
    # Primary: .version file
    version=$(get_installed_version)
    if [[ "$version" != "0.0.0" ]]; then
        echo "$version"
        return
    fi
    
    # Fallback: check .env for APP_VERSION
    if [[ -f ".env" ]]; then
        version=$(env_read .env APP_VERSION "")
        if [[ -n "$version" && "$version" != "dev" ]]; then
            print_verbose "Detected version from .env APP_VERSION: $version"
            echo "$version"
            return
        fi
    fi
    
    # Fallback: check running container labels
    if command -v docker &>/dev/null; then
        version=$(docker inspect assopos_backend --format '{{index .Config.Labels "app.version"}}' 2>/dev/null || true)
        if [[ -n "$version" && "$version" != "dev" ]]; then
            print_verbose "Detected version from container label: $version"
            echo "$version"
            return
        fi
    fi
    
    # Pre-versioning installation: containers exist but no version info.
    # Match both current (assopos_*) and legacy (bar_pos_*) container names
    # so instances from before the AssoPOS rename are also detected.
    if command -v docker &>/dev/null; then
        if docker ps -a --format '{{.Names}}' 2>/dev/null | grep -qE 'assopos_backend|bar_pos_backend'; then
            print_verbose "Pre-versioning installation detected (no version info available)"
            echo "0.0.0-pre"  # Signals: old install, version unknown
            return
        fi
    fi
    
    echo "0.0.0"
}

#===============================================================================
# PRE-FLIGHT CHECKS
#===============================================================================

preflight_checks() {
    local target="${1:-upgrade}"
    local errors=0
    
    print_step "Running pre-flight checks..."
    
    # Check disk space (need at least 2GB free)
    local avail_kb
    avail_kb=$(df -k . | awk 'NR==2 {print $4}')
    local avail_gb=$((avail_kb / 1024 / 1024))
    if [[ $avail_gb -lt 2 ]]; then
        print_error "Insufficient disk space: ${avail_gb}GB available, need at least 2GB"
        errors=$((errors + 1))
    else
        print_verbose "Disk space: ${avail_gb}GB available"
    fi
    
    # Check Docker daemon is running (only if Docker is installed)
    if command -v docker &>/dev/null; then
        if ! docker info &>/dev/null 2>&1; then
            print_error "Docker daemon is not running"
            print_info "Start Docker with: sudo systemctl start docker"
            errors=$((errors + 1))
        else
            print_verbose "Docker daemon is running"
        fi
    fi
    
    # For upgrade: verify database is accessible
    if [[ "$target" == "upgrade" ]]; then
        if is_service_running "db"; then
            print_verbose "Database container is running"
        else
            print_warning "Database container is not running - will start it during upgrade"
        fi
    fi
    
    # Verify VERSION file exists
    if [[ ! -f "VERSION" ]]; then
        print_error "VERSION file not found. Ensure you are in the TEV2 project root directory."
        errors=$((errors + 1))
    fi
    
    # Verify docker-compose.yml exists
    if [[ ! -f "docker-compose.yml" ]]; then
        print_error "docker-compose.yml not found. Ensure you are in the TEV2 project root directory."
        errors=$((errors + 1))
    fi
    
    if [[ $errors -gt 0 ]]; then
        print_error "Pre-flight checks failed with $errors error(s)"
        return 1
    fi
    
    print_success "Pre-flight checks passed"
    return 0
}

#===============================================================================
# DATABASE BACKUP FUNCTIONS
#===============================================================================

# Read database credentials from .env (with fallback defaults)
_get_db_user() {
    env_read .env POSTGRES_USER "assopos_user"
}

_get_db_name() {
    env_read .env POSTGRES_DB "assopos"
}

get_docker_cmd() {
    if docker info &>/dev/null 2>&1; then
        echo "docker"
    elif command -v sudo &>/dev/null && sudo docker info &>/dev/null 2>&1; then
        echo "sudo docker"
    else
        echo "docker"
    fi
}

# Check whether a compose service is running.
#
# Why this exists: older install.sh code grepped `docker compose ps` for the
# literal word "running" (e.g. `grep -qE "backend.*running"`). Modern Docker
# Compose (v2) renders the STATUS column as "Up X minutes (healthy)" rather
# than "running", so those greps always failed and produced false
# "container is not running" errors during validation — even when the
# containers were perfectly healthy (the HTTP health check passed).
#
# This helper uses the stable, machine-readable `--format` output and treats a
# service as running when its status begins with "Up" (the canonical running
# state across Docker/Compose versions). `service` is the compose service name
# (e.g. "backend", "frontend", "db").
is_service_running() {
    local service="$1"
    local dc
    dc=$(get_docker_cmd)
    # Output lines look like: "backend Up 9 minutes (healthy)"
    $dc compose ps --format '{{.Service}} {{.Status}}' 2>/dev/null \
        | awk -v svc="$service" '$1 == svc && $2 == "Up" { found=1 } END { exit !found }'
}

# Backup database before upgrade
backup_database() {
    local backup_dir="$BACKUP_DIR"
    local timestamp=$(date +%Y%m%d_%H%M%S)
    local backup_file="${backup_dir}/db_backup_${timestamp}.sql"
    local db_user=$(_get_db_user)
    local db_name=$(_get_db_name)
    
    mkdir -p "$backup_dir"
    
    local dc
    dc=$(get_docker_cmd)
    if ! is_service_running "db"; then
        print_info "Starting database container for backup..."
        $dc compose up -d db
        
        local wait_attempts=0
        while [[ $wait_attempts -lt 30 ]]; do
            if $dc compose exec -T db pg_isready -U "$db_user" -d "$db_name" > /dev/null 2>&1; then
                break
            fi
            wait_attempts=$((wait_attempts + 1))
            sleep 1
        done
        
        if [[ $wait_attempts -ge 30 ]]; then
            print_error "Database failed to start for backup"
            return 1
        fi
    fi
    
    print_info "Creating database backup..."
    print_verbose "Backup target: $backup_file (user=$db_user db=$db_name)"
    
    local pg_stderr_out=""
    if pg_stderr_out=$($(get_docker_cmd) compose exec -T db pg_dump -U "$db_user" "$db_name" 2>&1 >"$backup_file"); then
        # Verify backup file was created and is not empty
        if [[ ! -f "$backup_file" ]]; then
            print_error "Backup file was not created!"
            return 1
        fi

        local backup_size
        backup_size=$(wc -c < "$backup_file")
        if [[ "$backup_size" -eq 0 ]]; then
            print_error "Backup file is empty!"
            rm -f "$backup_file"
            return 1
        fi

        # A truncated dump (dropped connection) still passes size>0 — require
        # the pg_dump completion footer before blessing the rollback point.
        if ! tail -5 "$backup_file" | grep -q "PostgreSQL database dump complete"; then
            print_error "Backup file is truncated (no pg_dump completion footer)!"
            rm -f "$backup_file"
            return 1
        fi
        
        local size=$(du -h "$backup_file" | cut -f1)
        print_success "Database backup created: $backup_file ($size)"
        echo "$backup_file" > "${backup_dir}/.last_backup"
        
        # Rotate old backups
        rotate_backups
        
        return 0
    else
        print_error "Database backup failed!"
        return 1
    fi
}

# Restore database from backup
restore_database() {
    local backup_file="$1"
    local db_user=$(_get_db_user)
    local db_name=$(_get_db_name)
    
    if [[ ! -f "$backup_file" ]]; then
        print_error "Backup file not found: $backup_file"
        return 1
    fi
    
    # Validate backup file is not empty
    local backup_size
    backup_size=$(wc -c < "$backup_file")
    if [[ "$backup_size" -eq 0 ]]; then
        print_error "Backup file is empty, cannot restore"
        return 1
    fi
    
    print_info "Restoring database from: $backup_file"
    print_verbose "Restore target: user=$db_user db=$db_name"
    
    local dc
    dc=$(get_docker_cmd)
    
    $dc compose exec -T db psql -U "$db_user" -d postgres -c \
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${db_name}' AND pid <> pg_backend_pid();" 2>/dev/null
    $dc compose exec -T db psql -U "$db_user" -d postgres -c \
        "DROP DATABASE IF EXISTS ${db_name};" 2>/dev/null
    $dc compose exec -T db psql -U "$db_user" -d postgres -c \
        "CREATE DATABASE ${db_name};" 2>/dev/null

    local restore_log="/tmp/db_restore_$$.log"
    local filtered_backup
    filtered_backup=$(mktemp)

    grep -v '^\\restrict' "$backup_file" > "$filtered_backup"

    if $dc compose exec -T db psql -U "$db_user" -v ON_ERROR_STOP=1 "$db_name" < "$filtered_backup" > "$restore_log" 2>&1; then
        rm -f "$filtered_backup" "$restore_log"
        print_success "Database restored successfully"
        return 0
    else
        local exit_code=$?
        print_error "Database restore failed (exit code: $exit_code)!"
        if [[ -f "$restore_log" ]]; then
            print_error "Restore log (last 30 lines):"
            tail -30 "$restore_log" >&2
        fi
        rm -f "$filtered_backup" "$restore_log"
        return 1
    fi
}

# Get last backup file
get_last_backup() {
    if [[ -f "${BACKUP_DIR}/.last_backup" ]]; then
        cat "${BACKUP_DIR}/.last_backup"
    else
        echo ""
    fi
}

# Rotate backups, keeping only the most recent MAX_BACKUPS
rotate_backups() {
    local count
    count=$(find "$BACKUP_DIR" -name 'db_backup_*.sql' 2>/dev/null | wc -l)
    count=$(printf '%s' "$count" | tr -cd '0-9')
    count=${count:-0}
    
    if [[ "$count" -le $MAX_BACKUPS ]]; then
        return 0
    fi
    
    local to_delete=$((count - MAX_BACKUPS))
    print_info "Rotating old backups (keeping $MAX_BACKUPS most recent, removing $to_delete)..."
    
    find "$BACKUP_DIR" -name 'db_backup_*.sql' -type f | sort | head -n "$to_delete" | while read -r f; do
        print_verbose "Removing old backup: $f"
        rm -f "$f"
    done
}

#===============================================================================
# ENVIRONMENT VARIABLE MERGE FUNCTIONS
#===============================================================================

# Deprecated environment variables that should be removed or renamed
# Format: "old_name:new_name" or "old_name:" (colon-only means remove)
readonly DEPRECATED_ENV_VARS=(
    # Add entries here as variables are deprecated in future versions
    # Example: "OLD_VAR:NEW_VAR"
)

# Merge new environment variables from .env.example while preserving existing values
merge_env_variables() {
    local env_file=".env"
    local example_file=".env.example"
    
    if [[ ! -f "$example_file" ]]; then
        print_info "No .env.example found, skipping env merge"
        return 0
    fi
    
    if [[ ! -f "$env_file" ]]; then
        print_info "No existing .env found, copying from example"
        cp "$example_file" "$env_file"
        return 0
    fi
    
    print_info "Checking for new environment variables..."
    
    # Handle deprecated variable renames/removals
    for entry in "${DEPRECATED_ENV_VARS[@]}"; do
        local old_name="${entry%%:*}"
        local new_name="${entry##*:}"
        
        if grep -qE "^${old_name}=" "$env_file" 2>/dev/null; then
            if [[ -n "$new_name" ]]; then
                # Rename
                local old_value
                old_value=$(env_read "$env_file" "$old_name")
                print_warning "Migrating deprecated variable: $old_name -> $new_name"
                env_write "$env_file" "$new_name" "$old_value"
            fi
            # Remove old name
            sed -i "/^${old_name}=/d" "$env_file"
        fi
    done
    
    # Find new variables in .env.example that are missing from .env
    local new_vars=0
    local temp_file
    temp_file=$(mktemp)
    
    # Read existing variables into associative array
    declare -A existing_vars
    while IFS='=' read -r key value; do
        [[ -z "$key" || "$key" =~ ^# ]] && continue
        existing_vars["$key"]=1
    done < "$env_file"
    
    # Check for new variables in example (use default from example)
    while IFS='=' read -r key value; do
        [[ -z "$key" || "$key" =~ ^# ]] && continue
        if [[ -z "${existing_vars[$key]:-}" ]]; then
            echo "$key=$value" >> "$temp_file"
            print_info "  Adding new variable: $key"
            new_vars=$((new_vars + 1))
        fi
    done < "$example_file"
    
    if [[ $new_vars -gt 0 ]]; then
        echo "" >> "$env_file"
        echo "# === Added during upgrade ($(date -I)) ===" >> "$env_file"
        cat "$temp_file" >> "$env_file"
        print_success "Added $new_vars new environment variable(s) to .env"
    else
        print_info "No new environment variables to add"
    fi
    
    rm -f "$temp_file"
    
    # Preserve critical secrets from existing .env during upgrade
    preserve_existing_secrets
    
    # Refresh version tracking keys so container labels and build args
    # reflect the release being installed (an older .env would otherwise
    # keep the previously installed version forever)
    local new_app_version new_build_date
    new_app_version=$(get_new_version)
    new_build_date=$(grep "^BUILD_DATE=" VERSION 2>/dev/null | cut -d'=' -f2- || true)
    if [[ -n "$new_app_version" && "$new_app_version" != "unknown" ]]; then
        env_write "$env_file" "APP_VERSION" "$new_app_version"
        if [[ -n "$new_build_date" ]]; then
            env_write "$env_file" "BUILD_DATE" "$new_build_date"
        fi
        print_verbose "Refreshed APP_VERSION/BUILD_DATE in .env to $new_app_version"
    fi
    
    return 0
}

# Preserve existing secrets/passwords that should not be regenerated during upgrade
preserve_existing_secrets() {
    local env_file=".env"
    local backend_env_file="backend/.env"
    
    # Keys whose values must be preserved during upgrade (never overwrite)
    local -a preserve_keys=(
        "POSTGRES_PASSWORD"
        "JWT_SECRET"
        "POSTGRES_USER"
        "POSTGRES_DB"
    )
    
    for key in "${preserve_keys[@]}"; do
        local current_val
        current_val=$(env_read "$env_file" "$key" "")
        if [[ -n "$current_val" ]]; then
            print_verbose "Preserving existing value for $key"
        fi
    done
    
    # Ensure backend DATABASE_URL stays in sync with root credentials
    if [[ -f "$backend_env_file" ]]; then
        local db_user db_pass db_name
        db_user=$(env_read "$env_file" POSTGRES_USER "assopos_user")
        db_pass=$(env_read "$env_file" POSTGRES_PASSWORD "")
        db_name=$(env_read "$env_file" POSTGRES_DB "assopos")
        
        if [[ -n "$db_pass" ]]; then
            # Real password in the file (gitignored secret); masking belonged
            # on the console, not in the env the backend actually reads.
            local new_url="postgresql://${db_user}:${db_pass}@postgres:5432/${db_name}?schema=public"
            local old_url
            old_url=$(env_read "$backend_env_file" DATABASE_URL "")
            if [[ "$old_url" != "$new_url" ]]; then
                env_write "$backend_env_file" "DATABASE_URL" "$new_url"
                print_info "Updated backend DATABASE_URL to match root credentials"
            fi
        fi
    fi
}

#===============================================================================
# POST-UPGRADE VALIDATION FUNCTIONS
#===============================================================================

# Validate upgrade was successful
validate_upgrade() {
    print_info "Validating upgrade..."
    local errors=0
    
    local dc
    dc=$(get_docker_cmd)
    
    if ! is_service_running "backend"; then
        print_error "Backend container is not running"
        errors=$((errors + 1))
    else
        print_verbose "Backend container: running"
    fi
    
    if ! is_service_running "frontend"; then
        print_error "Frontend container is not running"
        errors=$((errors + 1))
    else
        print_verbose "Frontend container: running"
    fi
    
    if ! is_service_running "db"; then
        print_error "Database container is not running"
        errors=$((errors + 1))
    else
        print_verbose "Database container: running"
    fi
    
    # Check database connectivity using credentials from .env
    local db_user=$(_get_db_user)
    local db_name=$(_get_db_name)
    if ! $dc compose exec -T db pg_isready -U "$db_user" -d "$db_name" > /dev/null 2>&1; then
        print_error "Database is not ready"
        errors=$((errors + 1))
    else
        print_verbose "Database connectivity: OK"
    fi
    
    # Check backend health endpoint through the configured URL
    local url
    url=$(env_read .env URL "http://localhost")
    local nginx_port
    nginx_port=$(env_read .env NGINX_PORT "80")
    
    if command -v curl &>/dev/null; then
        local health_url="${url}:${nginx_port}/api/health"
        print_verbose "Checking health endpoint: $health_url"
        if ! curl -sf "$health_url" > /dev/null 2>&1; then
            print_warning "Backend health check failed at $health_url (may still be starting)"
        else
            print_verbose "Backend health endpoint: OK"
        fi
    fi
    
    # Verify migration status in the database. || true keeps a psql failure
    # (e.g. missing _prisma_migrations table) from aborting under set -e;
    # the -n guard below treats empty output as "no unresolved migrations".
    local pending_count
    pending_count=$($dc compose exec -T db psql -U "$db_user" -d "$db_name" -t -c \
        "SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NULL AND started_at IS NOT NULL;" 2>/dev/null | tr -d ' ' || true)
    if [[ -n "$pending_count" && "$pending_count" -gt 0 ]]; then
        print_error "Found $pending_count unresolved migrations in the database"
        errors=$((errors + 1))
    else
        print_verbose "Database migrations: all resolved"
    fi
    
    if [[ $errors -eq 0 ]]; then
        print_success "Upgrade validation passed"
        return 0
    else
        print_error "Upgrade validation failed with $errors error(s)"
        return 1
    fi
}

#===============================================================================
# MIGRATION VERIFICATION FUNCTIONS
#===============================================================================

# Resolve failed migrations in the database
resolve_failed_migrations() {
    print_info "Checking for failed migrations..."
    
    local db_user=$(_get_db_user)
    local db_name=$(_get_db_name)
    
    local dc
    dc=$(get_docker_cmd)

    if ! is_service_running "db"; then
        print_warning "Database container is not running, skipping migration check"
        return 0
    fi
    
    # Check for failed migrations in _prisma_migrations table.
    # || true: psql fails when the table doesn't exist yet (fresh volume);
    # without it set -e would abort the script instead of hitting the -z guard.
    local failed_count
    failed_count=$($dc compose exec -T db psql -U "$db_user" -d "$db_name" -t -c \
        "SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NULL AND started_at IS NOT NULL;" 2>/dev/null | tr -d ' ' || true)
    
    if [[ -z "$failed_count" ]]; then
        # Table might not exist yet (fresh install)
        print_info "Migration table not found (likely fresh install)"
        return 0
    fi
    
    if [[ "$failed_count" -gt 0 ]]; then
        print_warning "Found $failed_count failed migration(s)"
        
        # Get list of failed migrations
        print_info "Failed migrations:"
        $dc compose exec -T db psql -U "$db_user" -d "$db_name" -c \
            "SELECT migration_name, started_at FROM _prisma_migrations WHERE finished_at IS NULL AND started_at IS NOT NULL;" 2>/dev/null
        
        # Delete failed migration records to allow retry
        print_info "Marking failed migrations as rolled back..."
        $dc compose exec -T db psql -U "$db_user" -d "$db_name" -c \
            "DELETE FROM _prisma_migrations WHERE finished_at IS NULL AND started_at IS NOT NULL;" 2>/dev/null
        
        print_success "Failed migrations have been cleared"
    else
        print_info "No failed migrations found"
    fi
    
    return 0
}

# Verify database migrations are applied correctly
verify_migrations() {
    local max_attempts=30
    local attempt=0
    
    print_info "Verifying database migrations..."
    
    # Wait for backend container to be running
    local dc
    dc=$(get_docker_cmd)
    
    while [[ $attempt -lt $max_attempts ]]; do
        if is_service_running "backend"; then
            break
        fi
        attempt=$((attempt + 1))
        sleep 1
    done
    
    if [[ $attempt -ge $max_attempts ]]; then
        print_warning "Backend not ready after ${max_attempts}s, skipping migration verification"
        return 0  # Don't fail, migrations may still be running
    fi
    
    # Wait a moment for backend to fully initialize
    sleep 3
    
    # Run prisma migrate status inside backend container. Capture the exit
    # status via || so a non-zero prisma exit (pending/failed migrations)
    # reaches the handling below instead of aborting under set -e.
    local migrate_status
    local status_code=0
    migrate_status=$($dc compose exec -T backend npx prisma migrate status 2>&1) || status_code=$?
    
    print_verbose "Migration status exit code: $status_code"
    print_verbose "Migration status output: $migrate_status"
    
    if [[ $status_code -eq 0 ]]; then
        print_success "Database migrations verified successfully"
        echo "$migrate_status" | grep -E "Database schema is up to date|already in sync" > /dev/null 2>&1 && \
            print_info "All migrations are applied"
        return 0
    else
        # Check if it's just a warning or actual error
        if echo "$migrate_status" | grep -qE "error|Error|ERROR"; then
            print_error "Migration verification failed"
            print_info "Migration status output:"
            echo "$migrate_status"
            return 1
        else
            print_warning "Migration verification returned warnings"
            return 0
        fi
    fi
}

#===============================================================================
# UPGRADE FLOW FUNCTIONS
#===============================================================================

# Cleanup function called on error during upgrade
upgrade_cleanup() {
    local exit_code=$?
    
    if [[ "$UPGRADE_IN_PROGRESS" != "true" ]]; then
        return
    fi
    
    print_error "Upgrade interrupted during phase: ${UPGRADE_PHASE:-unknown}"
    print_error "Exit code: $exit_code"
    
    # If we started containers, warn about state
    if [[ "$CONTAINER_STARTED_BY_SCRIPT" == "true" ]]; then
        print_info "Containers may be in an inconsistent state"
        print_info "To attempt manual recovery:"
        print_info "  1. Check container status: docker compose ps"
        print_info "  2. Check logs: docker compose logs"
        print_info "  3. To rollback: ./install.sh --restore-backup"
        print_info "  4. To retry upgrade: ./install.sh"
    fi
    
    _log_file "UPGRADE FAILED during phase: ${UPGRADE_PHASE:-unknown} (exit code: $exit_code)"
}

# Main upgrade function
perform_upgrade() {
    local current_version="$1"
    local new_version
    new_version=$(get_new_version)
    
    UPGRADE_IN_PROGRESS=true
    trap upgrade_cleanup EXIT
    
    print_header "UPGRADE MODE"
    print_info "Current version: $current_version"
    print_info "New version: $new_version"
    _log_file "UPGRADE START: $current_version -> $new_version"
    
    # Phase 1: Pre-flight
    UPGRADE_PHASE="preflight"
    if ! preflight_checks "upgrade"; then
        print_error "Pre-flight checks failed. Aborting upgrade."
        UPGRADE_IN_PROGRESS=false
        trap - EXIT
        return 1
    fi
    
    # Phase 2: Database backup
    UPGRADE_PHASE="backup"
    if ! backup_database; then
        print_error "Database backup failed. Aborting upgrade."
        print_info "Ensure the database container is running: docker compose up -d db"
        UPGRADE_IN_PROGRESS=false
        trap - EXIT
        return 1
    fi
    
    # Phase 3: Stop containers
    UPGRADE_PHASE="stop-containers"
    print_info "Stopping containers..."
    $(get_docker_cmd) compose down
    print_verbose "Containers stopped"
    
    # Phase 4: Merge environment variables (preserves existing secrets)
    UPGRADE_PHASE="env-merge"
    merge_env_variables
    
    # Phase 5: Rebuild containers
    UPGRADE_PHASE="rebuild"
    print_info "Building new containers..."
    $(get_docker_cmd) compose build --no-cache
    
    # Phase 6: Start database first
    UPGRADE_PHASE="start-database"
    print_info "Starting database container..."
    $(get_docker_cmd) compose up -d db
    CONTAINER_STARTED_BY_SCRIPT=true
    
    # Wait for database to be ready
    print_info "Waiting for database to be ready..."
    local db_user=$(_get_db_user)
    local db_name=$(_get_db_name)
    local db_attempts=0
    while [[ $db_attempts -lt 30 ]]; do
        if $(get_docker_cmd) compose exec -T db pg_isready -U "$db_user" -d "$db_name" > /dev/null 2>&1; then
            print_success "Database is ready"
            break
        fi
        db_attempts=$((db_attempts + 1))
        sleep 1
    done
    
    if [[ $db_attempts -ge 30 ]]; then
        print_error "Database failed to start"
        UPGRADE_IN_PROGRESS=false
        trap - EXIT
        return 1
    fi
    
    # Phase 7: Resolve any failed migrations before starting backend
    UPGRADE_PHASE="resolve-migrations"
    resolve_failed_migrations
    
    # Phase 8: Start remaining containers (migrations run automatically via entrypoint)
    UPGRADE_PHASE="start-containers"
    print_info "Starting containers..."
    $(get_docker_cmd) compose up -d
    
    # Phase 9: Wait for containers to stabilise
    UPGRADE_PHASE="wait-for-healthy"
    print_info "Waiting for containers to start..."
    sleep 10
    
    # Phase 10: Verify migrations
    UPGRADE_PHASE="verify-migrations"
    verify_migrations
    
    # Phase 10b: Run post-upgrade data migrations (version-gated)
    UPGRADE_PHASE="post-upgrade-data"
    run_post_upgrade_data_migrations "$current_version"
    
    # Phase 11: Validate upgrade
    UPGRADE_PHASE="validate"
    if validate_upgrade; then
        save_installed_version "$new_version" "upgrade" "$current_version"
        UPGRADE_IN_PROGRESS=false
        trap - EXIT
        
        print_success "=========================================="
        print_success "UPGRADE COMPLETE: $current_version -> $new_version"
        print_success "=========================================="
        print_info ""
        print_info "Upgrade Summary:"
        print_info "  - Database backup created in $BACKUP_DIR/"
        print_info "  - Containers rebuilt with new version"
        print_info "  - Database migrations applied automatically"
        print_info "  - Post-upgrade data scripts executed (if applicable)"
        print_info "  - Existing configuration and secrets preserved"
        print_info ""
        print_info "To rollback if needed: ./install.sh --restore-backup"
        
        _log_file "UPGRADE COMPLETE: $current_version -> $new_version"
        return 0
    else
        UPGRADE_IN_PROGRESS=false
        trap - EXIT
        
        print_error "=========================================="
        print_error "UPGRADE VALIDATION FAILED"
        print_error "=========================================="
        print_info "To rollback, run: ./install.sh --restore-backup"
        print_info "To check logs: docker compose logs"
        
        _log_file "UPGRADE VALIDATION FAILED: $current_version -> $new_version"
        return 1
    fi
}

#===============================================================================
# POST-UPGRADE DATA MIGRATIONS
#===============================================================================

# Version that introduced the StockConsumptionLedger table.
# Upgrades from versions older than this must run the backfill script to
# populate consumption ledger rows for historical transactions.
readonly LEDGER_VERSION="1.2.2"

# Run version-gated one-time data scripts after schema migrations.
# Each script is idempotent, so running it when not needed is harmless,
# but we gate by version to avoid unnecessary work.
run_post_upgrade_data_migrations() {
    local current_version="$1"
    local dc
    dc=$(get_docker_cmd)
    
    print_info "Running post-upgrade data migrations..."
    
    # ------------------------------------------------------------------
    # StockConsumptionLedger backfill (introduced in $LEDGER_VERSION)
    # ------------------------------------------------------------------
    # Only run when upgrading from a version older than the ledger version.
    # Fresh installs and upgrades from >= $LEDGER_VERSION are skipped.
    local need_backfill=false
    if [[ "$current_version" == "0.0.0-pre" ]]; then
        # Pre-versioning install: always backfill to be safe
        need_backfill=true
    elif compare_versions "$current_version" "$LEDGER_VERSION"; then
        # current < ledger version → backfill needed
        need_backfill=true
    fi
    
    if [[ "$need_backfill" == "true" ]]; then
        print_info "Backfilling StockConsumptionLedger for historical transactions (from version $current_version)..."
        
        local backfill_script="dist/scripts/backfillConsumptionLedger.js"
        local backfill_output
        backfill_output=$($dc compose exec -T backend node "$backfill_script" 2>&1) || true
        
        # The script logs a summary; surface it to the user
        echo "$backfill_output"
        
        if echo "$backfill_output" | grep -qi "error\|failed"; then
            print_warning "Consumption ledger backfill reported errors (see output above)."
            print_info "The script is idempotent - you can re-run it later inside the container:"
            print_info "  docker compose exec backend node $backfill_script"
        else
            print_success "Consumption ledger backfill completed"
        fi
    else
        print_verbose "Consumption ledger already present (version $current_version >= $LEDGER_VERSION), skipping backfill"
    fi
    
    print_success "Post-upgrade data migrations complete"
}

# Restore from backup option
restore_from_backup() {
    local backup_file
    backup_file=$(get_last_backup)
    
    if [[ -z "$backup_file" ]]; then
        print_error "No backup found to restore"
        print_info "Backups are stored in $BACKUP_DIR/"
        return 1
    fi
    
    if [[ ! -f "$backup_file" ]]; then
        print_error "Last backup file not found: $backup_file"
        return 1
    fi
    
    print_info "This will restore the database from: $backup_file"
    print_warning "All data created after this backup will be lost!"
    
    if ! confirm "Continue with restore?" "n"; then
        print_info "Restore cancelled"
        return 1
    fi
    
    print_info "Starting database container..."
    $(get_docker_cmd) compose up -d db
    
    print_info "Waiting for database to be ready..."
    local db_attempts=0
    local db_user=$(_get_db_user)
    while [[ $db_attempts -lt 30 ]]; do
        if $(get_docker_cmd) compose exec -T db pg_isready -U "$db_user" > /dev/null 2>&1; then
            break
        fi
        db_attempts=$((db_attempts + 1))
        sleep 1
    done
    
    if [[ $db_attempts -ge 30 ]]; then
        print_error "Database failed to start"
        return 1
    fi
    
    if restore_database "$backup_file"; then
        print_info "Restarting all containers..."
        $(get_docker_cmd) compose up -d
        print_success "Restore complete"
        return 0
    else
        return 1
    fi
}

# Set up error trap after functions are defined
trap 'print_error "Error on line $LINENO (phase: ${UPGRADE_PHASE:-main}). Command: $BASH_COMMAND"; _log_file "ERROR on line $LINENO: $BASH_COMMAND"' ERR
trap 'print_warning "Interrupted (phase: ${UPGRADE_PHASE:-main})"; UPGRADE_IN_PROGRESS=false; exit 130' INT
trap 'print_warning "Terminated (phase: ${UPGRADE_PHASE:-main})"; UPGRADE_IN_PROGRESS=false; exit 143' TERM

#===============================================================================
# HELP FUNCTION
#===============================================================================

show_help() {
    cat << 'EOF'
TEV2 Installation Script

Usage: ./install.sh [OPTIONS]

Options:
  -h, --help            Show this help message and exit
  -n, --non-interactive Run in non-interactive mode with default values
  -v, --verbose         Enable verbose output for detailed tracking
  --skip-docker         Skip Docker installation (use if Docker is already installed)
  --reset-db            Reset the database volume (WARNING: deletes all data!)
  --restore-backup      Restore database from the most recent backup
  --url URL             Set application URL (for non-interactive mode)
  --nginx-port PORT     Set Nginx port (for non-interactive mode)
  --db-user USER        Set database username (for non-interactive mode)
  --db-password PASS    Set database password (for non-interactive mode)
  --db-name NAME        Set database name (for non-interactive mode)
  --env ENV             Set environment (development/production)

Upgrade Behaviour:
  - Automatically detects previous installations (even pre-versioning)
  - Preserves all existing configuration and secrets during upgrade
  - Creates a database backup before any migration
  - Runs version-gated data backfill scripts after schema migrations
  - Logs all operations to ./install.log

Examples:
  ./install.sh                    # Interactive installation
  ./install.sh --non-interactive  # Non-interactive with defaults
  ./install.sh --verbose          # Verbose mode with detailed tracking
  ./install.sh --skip-docker      # Skip Docker installation
  ./install.sh --url http://192.168.1.100 --nginx-port 8080
  ./install.sh --reset-db         # Reset database and start fresh
  ./install.sh --restore-backup   # Restore from last backup

EOF
    exit 0
}

#===============================================================================
# PREREQUISITE CHECKS
#===============================================================================

check_prerequisites() {
    print_header "Checking Prerequisites"
    
    # Check if running on Linux
    if [[ "$(uname -s)" != "Linux" ]]; then
        print_error "This script is designed for Linux systems only."
        exit 1
    fi
    print_success "Running on Linux"
    
    # Check for root/sudo access
    if [[ $EUID -ne 0 ]]; then
        if ! command -v sudo &> /dev/null; then
            print_error "This script requires root privileges or sudo access."
            exit 1
        fi
        SUDO="sudo"
        print_info "Will use sudo for privileged operations"
    else
        SUDO=""
        print_success "Running as root"
    fi
    
    # Check for required commands
    local required_commands=("curl" "wget" "openssl" "gawk" "hostname")
    local missing_commands=()
    
    for cmd in "${required_commands[@]}"; do
        if ! command -v "$cmd" &> /dev/null; then
            missing_commands+=("$cmd")
        fi
    done
    
    if [[ ${#missing_commands[@]} -gt 0 ]]; then
        print_warning "Missing required commands: ${missing_commands[*]}"
        print_info "Attempting to install missing commands..."
        install_basic_tools
    fi
    
    print_success "All prerequisites met"
}

install_basic_tools() {
    # Call detect_distro if not already detected
    if [[ -z "${DISTRO_FAMILY:-}" ]]; then
        detect_distro
    fi
    
    print_info "Installing basic tools (curl, wget, openssl, gawk, hostname)..."
    
    case "${DISTRO_FAMILY:-}" in
        debian)
            $SUDO apt-get update -qq
            DEBIAN_FRONTEND=noninteractive $SUDO apt-get install -y -qq curl wget openssl gawk hostname
            ;;
        redhat)
            $SUDO dnf install -y -q curl wget openssl gawk hostname 2>/dev/null || $SUDO yum install -y -q curl wget openssl gawk hostname
            ;;
        arch)
            $SUDO pacman -S --noconfirm --needed curl wget openssl gawk inetutils
            ;;
        suse)
            $SUDO zypper --non-interactive install -y curl wget openssl gawk hostname
            ;;
        alpine)
            $SUDO apk add --no-cache curl wget openssl gawk hostname
            ;;
    esac
    
    # Verify installation
    local failed=()
    for cmd in curl wget openssl gawk hostname; do
        if ! command -v "$cmd" &> /dev/null; then
            failed+=("$cmd")
        fi
    done
    
    if [[ ${#failed[@]} -gt 0 ]]; then
        print_error "Failed to install the following tools: ${failed[*]}"
        return 1
    fi
    
    print_success "Basic tools installed successfully"
}

#===============================================================================
# DISTRIBUTION DETECTION
#===============================================================================

detect_distro() {
    print_step "Detecting Linux distribution..."
    
    DISTRO=""
    DISTRO_FAMILY=""
    DISTRO_VERSION=""
    
    # Check /etc/os-release first
    if [[ -f /etc/os-release ]]; then
        # shellcheck source=/dev/null
        source /etc/os-release
        DISTRO="${ID}"
        # shellcheck disable=SC2034 # DISTRO_VERSION is used for display/logging
        DISTRO_VERSION="${VERSION_ID:-unknown}"
        
        # Determine distro family
        case "$ID" in
            ubuntu|debian|linuxmint|pop|elementary|kali|mx)
                DISTRO_FAMILY="debian"
                ;;
            fedora|rhel|centos|almalinux|rocky|ol|scientific)
                DISTRO_FAMILY="redhat"
                ;;
            arch|manjaro|endeavouros|garuda|arco)
                DISTRO_FAMILY="arch"
                ;;
            opensuse*|sles|sled)
                DISTRO_FAMILY="suse"
                ;;
            alpine)
                DISTRO_FAMILY="alpine"
                ;;
            *)
                # Check ID_LIKE for derivative distributions
                case "${ID_LIKE:-}" in
                    *debian*|*ubuntu*)
                        DISTRO_FAMILY="debian"
                        ;;
                    *rhel*|*fedora*|*centos*)
                        DISTRO_FAMILY="redhat"
                        ;;
                    *arch*)
                        DISTRO_FAMILY="arch"
                        ;;
                    *suse*)
                        DISTRO_FAMILY="suse"
                        ;;
                    *)
                        print_error "Unsupported distribution: $ID"
                        print_info "Supported distributions: Ubuntu/Debian, Fedora/RHEL/CentOS, Arch/Manjaro, openSUSE, Alpine"
                        exit 1
                        ;;
                esac
                ;;
        esac
    else
        # Fallback detection methods
        if [[ -f /etc/debian_version ]]; then
            DISTRO_FAMILY="debian"
            DISTRO="debian"
        elif [[ -f /etc/redhat-release ]]; then
            DISTRO_FAMILY="redhat"
            DISTRO="rhel"
        elif [[ -f /etc/arch-release ]]; then
            DISTRO_FAMILY="arch"
            DISTRO="arch"
        elif [[ -f /etc/SuSE-release ]]; then
            DISTRO_FAMILY="suse"
            DISTRO="suse"
        elif [[ -f /etc/alpine-release ]]; then
            DISTRO_FAMILY="alpine"
            DISTRO="alpine"
        else
            print_error "Could not detect Linux distribution"
            exit 1
        fi
    fi
    
    print_success "Detected: ${PRETTY_NAME:-$DISTRO} ($DISTRO_FAMILY family)"
}

#===============================================================================
# DOCKER INSTALLATION FUNCTIONS
#===============================================================================

check_docker_installed() {
    if command -v docker &> /dev/null && docker --version &> /dev/null; then
        # shellcheck disable=SC2034 # DOCKER_INSTALLED is used for external state tracking
        DOCKER_INSTALLED=true
        print_success "Docker is already installed: $(docker --version)"
        return 0
    fi
    # shellcheck disable=SC2034 # DOCKER_INSTALLED is used for external state tracking
    DOCKER_INSTALLED=false
    return 1
}

check_docker_compose_installed() {
    if docker compose version &> /dev/null 2>&1; then
        # shellcheck disable=SC2034 # DOCKER_COMPOSE_INSTALLED is used for external state tracking
        DOCKER_COMPOSE_INSTALLED=true
        print_success "Docker Compose is already installed: $(docker compose version)"
        return 0
    elif command -v docker-compose &> /dev/null; then
        # shellcheck disable=SC2034 # DOCKER_COMPOSE_INSTALLED is used for external state tracking
        DOCKER_COMPOSE_INSTALLED=true
        print_success "Docker Compose is already installed: $(docker-compose --version)"
        return 0
    fi
    # shellcheck disable=SC2034 # DOCKER_COMPOSE_INSTALLED is used for external state tracking
    DOCKER_COMPOSE_INSTALLED=false
    return 1
}

install_docker_debian() {
    print_info "Installing Docker for Debian/Ubuntu..."
    
    # Remove old versions
    $SUDO apt-get remove -y docker docker-engine docker.io containerd runc 2>/dev/null || true
    
    # Update package index
    $SUDO apt-get update -qq
    
    # Install dependencies
    $SUDO apt-get install -y -qq \
        ca-certificates \
        curl \
        gnupg \
        lsb-release
    
    # Add Docker's official GPG key
    local keyring_dir="/usr/share/keyrings"
    $SUDO mkdir -p "$keyring_dir"
    
    # Determine the actual distro for Docker repo (map derivatives to their parent)
    local docker_distro="$DISTRO"
    case "$DISTRO" in
        linuxmint|pop|elementary|kali|mx)
            # These are Ubuntu/Debian derivatives - try Ubuntu first, then Debian
            if curl -fsSL "https://download.docker.com/linux/ubuntu/dists/$(. /etc/os-release && echo "$VERSION_CODENAME")/" &>/dev/null; then
                docker_distro="ubuntu"
            else
                docker_distro="debian"
            fi
            ;;
    esac
    
    # Add Docker's official GPG key with proper error handling
    if ! curl -fsSL "https://download.docker.com/linux/${docker_distro}/gpg" | $SUDO gpg --dearmor -o "$keyring_dir/docker.gpg" 2>&1; then
        print_error "Failed to import Docker GPG key"
        print_info "This could be a network issue or the keyring directory is not accessible"
        exit 1
    fi
    
    # Set up repository
    local arch
    local codename
    arch=$(dpkg --print-architecture)
    codename=$(. /etc/os-release && echo "$VERSION_CODENAME")
    
    # Fallback if VERSION_CODENAME is empty (minimal/custom Debian builds)
    if [[ -z "$codename" ]]; then
        codename=$(lsb_release -cs 2>/dev/null || grep -oP 'VERSION_CODENAME=\K\w+' /etc/os-release 2>/dev/null || true)
    fi
    
    # Handle derivatives that might not have a Docker repo
    if [[ -z "$codename" ]] || ! curl -fsSL "https://download.docker.com/linux/$docker_distro/dists/$codename/" &>/dev/null; then
        # Try to detect Ubuntu version from ID_LIKE or default to a known stable version
        if [[ "$docker_distro" == "ubuntu" ]]; then
            codename="jammy"  # Ubuntu 22.04 LTS (most compatible)
        else
            codename="bookworm"  # Debian 12
        fi
    fi
    
    echo "deb [arch=$arch signed-by=$keyring_dir/docker.gpg] https://download.docker.com/linux/$docker_distro $codename stable" | \
        $SUDO tee /etc/apt/sources.list.d/docker.list > /dev/null
    
    # Install Docker
    $SUDO apt-get update -qq
    $SUDO apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    
    print_success "Docker installed successfully"
}

install_docker_redhat() {
    print_info "Installing Docker for RHEL/Fedora/CentOS..."
    
    # Remove old versions (ignore errors if packages don't exist)
    $SUDO dnf remove -y docker docker-client docker-client-latest docker-common \
        docker-latest docker-latest-logrotate docker-logrotate docker-selinux \
        docker-engine-selinux docker-engine 2>/dev/null || true
    
    # Install dnf-plugins-core if needed
    $SUDO dnf install -y -q dnf-plugins-core 2>/dev/null || $SUDO yum install -y -q yum-utils 2>/dev/null || true
    
    # Detect if we're using dnf5 (Fedora 41+) by checking the major version
    local is_dnf5=false
    if command -v dnf &> /dev/null; then
        local dnf_major
        # Extract first number from version (compatible with both GNU and BSD grep)
        dnf_major=$(dnf --version 2>/dev/null | head -1 | grep -o '[0-9]*' | head -1)
        dnf_major=${dnf_major:-4}  # Default to 4 if detection fails
        if [[ "$dnf_major" -ge 5 ]]; then
            is_dnf5=true
            print_info "Detected dnf5 (version $dnf_major)"
        fi
    fi
    
    # Add Docker repository
    local repo_url
    if [[ "$DISTRO" == "fedora" ]]; then
        repo_url="https://download.docker.com/linux/fedora/docker-ce.repo"
    else
        repo_url="https://download.docker.com/linux/centos/docker-ce.repo"
    fi
    
    # Try different methods to add the repository
    local repo_added=false
    
    # Method 1: dnf5 syntax (Fedora 41+)
    if [[ "$is_dnf5" == "true" ]]; then
        print_info "Trying dnf5 syntax to add repository..."
        if $SUDO dnf config-manager addrepo --from-repofile="$repo_url" 2>&1; then
            print_info "Added Docker repository using dnf5 syntax"
            repo_added=true
        fi
    fi
    
    # Method 2: dnf4 syntax (older Fedora/RHEL)
    if [[ "$repo_added" == "false" ]] && [[ "$is_dnf5" == "false" ]]; then
        print_info "Trying dnf4 syntax to add repository..."
        if $SUDO dnf config-manager --add-repo "$repo_url" 2>&1; then
            print_info "Added Docker repository using dnf4 syntax"
            repo_added=true
        fi
    fi
    
    # Method 3: yum-config-manager (RHEL/CentOS fallback)
    if [[ "$repo_added" == "false" ]]; then
        print_info "Trying yum-config-manager to add repository..."
        if $SUDO yum-config-manager --add-repo "$repo_url" 2>&1; then
            print_info "Added Docker repository using yum-config-manager"
            repo_added=true
        fi
    fi
    
    # Method 4: Direct download (most reliable fallback)
    if [[ "$repo_added" == "false" ]]; then
        print_info "Adding Docker repository by direct download..."
        if command -v curl &> /dev/null; then
            if $SUDO curl -fsSL "$repo_url" -o /etc/yum.repos.d/docker-ce.repo 2>&1; then
                print_info "Downloaded Docker repository file"
                repo_added=true
            fi
        elif command -v wget &> /dev/null; then
            if $SUDO wget -q "$repo_url" -O /etc/yum.repos.d/docker-ce.repo 2>&1; then
                print_info "Downloaded Docker repository file"
                repo_added=true
            fi
        fi
    fi
    
    if [[ "$repo_added" == "false" ]]; then
        print_error "Failed to add Docker repository"
        exit 1
    fi
    
    # Install Docker
    print_info "Installing Docker packages..."
    if ! $SUDO dnf install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin 2>/dev/null; then
        if ! $SUDO yum install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin 2>/dev/null; then
            print_error "Failed to install Docker packages"
            exit 1
        fi
    fi
    
    print_success "Docker installed successfully"
}

install_docker_arch() {
    print_info "Installing Docker for Arch Linux/Manjaro..."
    
    # Update package database
    $SUDO pacman -Sy
    
    # Install Docker
    $SUDO pacman -S --noconfirm --needed docker
    
    # Check if docker compose plugin is included
    # In Arch, docker-compose is available as a separate package
    # The docker package may or may not include the compose plugin
    if ! docker compose version &>/dev/null 2>&1; then
        # Install docker-compose as standalone package
        print_info "Installing docker-compose..."
        $SUDO pacman -S --noconfirm --needed docker-compose 2>/dev/null || true
    fi
    
    print_success "Docker installed successfully"
}

install_docker_suse() {
    print_info "Installing Docker for openSUSE..."
    
    # openSUSE has Docker in its official repositories
    # Docker Inc. doesn't provide official repos for openSUSE
    
    # Refresh repositories
    $SUDO zypper refresh
    
    # Install Docker from openSUSE official repos
    # Package names in openSUSE: docker and docker-compose or docker-compose-plugin
    $SUDO zypper --gpg-auto-import-keys --non-interactive install -y docker
    
    # Check if docker-compose-plugin is available, otherwise install docker-compose
    if zypper search -x docker-compose-plugin &>/dev/null; then
        $SUDO zypper --gpg-auto-import-keys --non-interactive install -y docker-compose-plugin || \
        $SUDO zypper --gpg-auto-import-keys --non-interactive install -y docker-compose
    else
        $SUDO zypper --gpg-auto-import-keys --non-interactive install -y docker-compose
    fi
    
    # Enable docker service
    $SUDO systemctl enable docker
    
    print_success "Docker installed successfully"
}

install_docker_alpine() {
    print_info "Installing Docker for Alpine Linux..."
    
    # Enable community repository if not enabled
    if ! grep -q "community" /etc/apk/repositories; then
        local alpine_version
        alpine_version=$(cut -d'.' -f1-2 < /etc/alpine-release)
        echo "http://dl-cdn.alpinelinux.org/alpine/${alpine_version}/community" | \
            $SUDO tee -a /etc/apk/repositories
        $SUDO apk update
    fi
    
    # Install Docker
    # Note: docker-cli-compose is the correct package name for docker compose in Alpine
    $SUDO apk add docker docker-cli-compose
    
    # Enable docker service at boot
    $SUDO rc-update add docker boot 2>/dev/null || true
    
    print_success "Docker installed successfully"
}

install_docker() {
    print_header "Installing Docker"
    
    if check_docker_installed && check_docker_compose_installed; then
        if confirm "Docker and Docker Compose are already installed. Reinstall?" "n"; then
            print_info "Proceeding with reinstallation..."
        else
            print_info "Skipping Docker installation"
            return 0
        fi
    fi
    
    case "$DISTRO_FAMILY" in
        debian)
            install_docker_debian
            ;;
        redhat)
            install_docker_redhat
            ;;
        arch)
            install_docker_arch
            ;;
        suse)
            install_docker_suse
            ;;
        alpine)
            install_docker_alpine
            ;;
    esac
    
    # Add user to docker group
    local current_user=${SUDO_USER:-$USER}
    if [[ -n "$current_user" ]] && [[ "$current_user" != "root" ]]; then
        if ! groups "$current_user" | grep -q docker; then
            print_info "Adding user '$current_user' to docker group..."
            $SUDO usermod -aG docker "$current_user"
            print_warning "User added to docker group, but group membership requires re-login to take effect."
            print_info "The script will use sudo for docker commands for the remainder of this session."
            print_info "After logging out and back in, docker commands will work without sudo."
        fi
    fi
    
    # Start Docker service
    if confirm "Start Docker service now?" "y"; then
        start_docker_service
    fi
}

start_docker_service() {
    print_info "Starting Docker service..."
    
    if command -v systemctl &> /dev/null; then
        $SUDO systemctl enable docker
        $SUDO systemctl start docker
        print_success "Docker service started and enabled"
    elif command -v service &> /dev/null; then
        $SUDO service docker start
        $SUDO rc-update add docker default 2>/dev/null || true
        print_success "Docker service started"
    else
        # Fallback: start dockerd directly in background
        print_info "Starting dockerd directly (no systemctl/service available)..."
        $SUDO dockerd &
        local dockerd_pid=$!
        sleep 2  # Give dockerd a moment to start
        
        # Verify dockerd is running
        if ! kill -0 "$dockerd_pid" 2>/dev/null; then
            print_error "Docker daemon failed to start"
            print_info "Try running 'dockerd' manually to see error messages"
            exit 1
        fi
        print_success "Docker daemon started (PID: $dockerd_pid)"
    fi
    
    # Wait for Docker to be ready
    print_info "Waiting for Docker to be ready..."
    local max_attempts=30
    local attempt=0
    while true; do
        # Try with sudo first (in case user isn't in docker group yet)
        if $SUDO docker info &> /dev/null 2>&1; then
            print_success "Docker is ready"
            return 0
        fi
        # Also try without sudo (in case user is in docker group)
        if docker info &> /dev/null 2>&1; then
            print_success "Docker is ready"
            return 0
        fi
        attempt=$((attempt + 1))
        if [[ $attempt -ge $max_attempts ]]; then
            print_error "Docker failed to start"
            print_info "Check Docker status with: systemctl status docker"
            print_info "Check Docker logs with: journalctl -xeu docker"
            exit 1
        fi
        sleep 1
    done
}

#===============================================================================
# ENVIRONMENT CONFIGURATION
#===============================================================================

configure_environment() {
    print_header "Environment Configuration"
    
    # Check if .env files already exist
    local reconfigure=false
    if [[ -f ".env" ]]; then
        print_warning "An .env file already exists"
        if confirm "Do you want to reconfigure?" "n"; then
            reconfigure=true
            # Backup existing .env
            cp ".env" ".env.backup.$(date +%Y%m%d%H%M%S)"
            print_info "Existing .env backed up"
        fi
    fi
    
    if [[ "$reconfigure" == "false" ]] && [[ -f ".env" ]]; then
        print_info "Using existing .env configuration"
        return 0
    fi
    
    # When reconfiguring during upgrade, preserve existing secrets by reading them first
    local existing_postgres_password=""
    local existing_jwt_secret=""
    local existing_postgres_user=""
    local existing_postgres_db=""
    
    if [[ -f ".env" ]]; then
        existing_postgres_password=$(env_read .env POSTGRES_PASSWORD "")
        existing_jwt_secret=$(env_read .env JWT_SECRET "")
        existing_postgres_user=$(env_read .env POSTGRES_USER "")
        existing_postgres_db=$(env_read .env POSTGRES_DB "")
    fi
    
    print_info "Let's configure your application. Press Enter to accept defaults."
    printf '\n'
    
    #===========================================================================
    # Root .env Configuration
    #===========================================================================
    print_step "Configuring root environment variables..."
    
    # URL Configuration
    printf '\n'
    print_info "Application URL Configuration:"
    printf '  1) localhost - Use http://localhost (for local development)\n'
    printf '  2) LAN IP    - Use your local network IP (for LAN access)\n'
    printf '  3) Custom    - Enter a custom URL\n'
    printf '\n'
    
    local url_choice
    if [[ "$NON_INTERACTIVE" == "true" ]]; then
        url_choice="1"
    else
        read -r -p "Select URL type [1-3] (default: 1): " url_choice
        url_choice=${url_choice:-1}
    fi
    
    case "$url_choice" in
        1)
            URL="${CLI_URL:-http://localhost}"
            ;;
        2)
            local lan_ip
            lan_ip=$(hostname -I | awk '{print $1}')
            URL="${CLI_URL:-http://${lan_ip}}"
            ;;
        3)
            URL=$(prompt_input "Enter custom URL" "${CLI_URL:-http://localhost}")
            ;;
        *)
            URL="${CLI_URL:-http://localhost}"
            ;;
    esac
    
    # Validate URL
    while ! validate_url "$URL"; do
        print_warning "Invalid URL format. URL must start with http:// or https://"
        URL=$(prompt_input "Enter valid URL" "http://localhost")
    done
    
    # Nginx Port
    printf '\n'
    print_info "Nginx Port: The port where the application will be accessible."
    NGINX_PORT=$(prompt_input "Nginx port" "${CLI_NGINX_PORT:-80}")
    while ! validate_port "$NGINX_PORT"; do
        print_warning "Invalid port number. Must be between 1 and 65535"
        NGINX_PORT=$(prompt_input "Nginx port" "80")
    done
    
    # Expose DB / frontend ports: dead knobs — the main compose never read
    # them (exposure is the docker-compose.override.yml mechanism, documented
    # in the example file). Prompts removed to stop implying they work.

    # Database Configuration
    print_step "Configuring database settings..."
    
    # Preserve existing user/db or use defaults
    POSTGRES_USER=$(prompt_input "Database username" "${CLI_DB_USER:-${existing_postgres_user:-assopos_user}}")
    
    printf '\n'
    print_info "Database Password: A secure password is recommended for production."
    if [[ -n "$existing_postgres_password" ]]; then
        print_info "An existing database password was found in .env and will be preserved."
        POSTGRES_PASSWORD="$existing_postgres_password"
        print_success "Preserving existing database password"
    else
        if confirm "Generate a secure password automatically?" "y"; then
            POSTGRES_PASSWORD=$(generate_secure_password)
            print_success "Generated secure password"
        else
            POSTGRES_PASSWORD=$(prompt_input "Database password" "${CLI_DB_PASSWORD:-$(generate_secure_password)}" "true")
        fi
    fi
    
    POSTGRES_DB=$(prompt_input "Database name" "${CLI_DB_NAME:-${existing_postgres_db:-assopos}}")
    
    # JWT Secret
    printf '\n'
    print_info "JWT Secret: A secret key used to sign authentication tokens."
    print_info "This should be a long, random string (64+ characters)."
    if [[ -n "$existing_jwt_secret" ]]; then
        JWT_SECRET="$existing_jwt_secret"
        print_success "Preserving existing JWT secret"
    else
        JWT_SECRET=$(generate_jwt_secret)
        print_success "Generated secure JWT secret (128 characters)"
    fi

    # Seed admin password: fresh installs get a generated password (printed
    # in the final summary, passed to the backend via compose so the seed can
    # actually create the admin user); an existing .env value is preserved.
    SEED_ADMIN_PASSWORD=$(env_read ".env" SEED_ADMIN_PASSWORD "")
    if [[ -n "$SEED_ADMIN_PASSWORD" ]]; then
        print_success "Preserving existing seed admin password"
    else
        SEED_ADMIN_PASSWORD=$(generate_secure_password)
        print_success "Generated seed admin password"
    fi
    
    # Node Environment
    printf '\n'
    print_info "Environment Mode:"
    printf '  - development: Enables debug features, detailed error messages\n'
    printf '  - production:  Optimized for production, minimal error exposure\n'
    printf '\n'
    if confirm "Run in production mode?" "n"; then
        NODE_ENV="production"
    else
        NODE_ENV="development"
    fi
    
    #===========================================================================
    # Backend .env Configuration
    #===========================================================================
    print_step "Configuring backend environment variables..."
    
    # Backend Port
    BACKEND_PORT=$(prompt_input "Backend API port" "3001")
    while ! validate_port "$BACKEND_PORT"; do
        print_warning "Invalid port number. Must be between 1 and 65535"
        BACKEND_PORT=$(prompt_input "Backend API port" "3001")
    done
    
    # Log Level
    printf '\n'
    print_info "Log Level: Controls the verbosity of application logs."
    printf '  - error: Only errors\n'
    printf '  - warn:  Warnings and errors\n'
    printf '  - info:  General information, warnings, and errors (recommended)\n'
    printf '  - debug: Detailed debugging information\n'
    printf '\n'
    LOG_LEVEL=$(prompt_input "Log level" "info")
    
    # Debug Logging
    if confirm "Enable debug logging?" "n"; then
        DEBUG_LOGGING="true"
    else
        DEBUG_LOGGING="false"
    fi
    
    #===========================================================================
    # Write .env files
    #===========================================================================
    write_env_files
}

write_env_files() {
    print_step "Writing environment files..."
    
    # Read version information
    local APP_VERSION="dev"
    local BUILD_DATE="unknown"
    
    if [[ -f "VERSION" ]]; then
        APP_VERSION=$(grep "^VERSION=" VERSION | cut -d'=' -f2)
        BUILD_DATE_FROM_FILE=$(grep "^BUILD_DATE=" VERSION | cut -d'=' -f2)
        if [[ -n "$BUILD_DATE_FROM_FILE" ]]; then
            BUILD_DATE="$BUILD_DATE_FROM_FILE"
        fi
    fi
    
    # If no BUILD_DATE in VERSION file, use current date
    if [[ "$BUILD_DATE" == "unknown" ]]; then
        BUILD_DATE=$(date +%Y-%m-%d)
    fi
    
    # Construct DATABASE_URL — real password: this is a 600-mode, gitignored
    # secrets file; a literal *** here breaks every source-side Prisma run
    # and gets re-written on every upgrade.
    DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}?schema=public"
    
    # Write root .env
    cat > .env << EOF
#===============================================================================
# TEV2 Application Configuration
# Generated by install.sh on $(date)
#===============================================================================

# Application URL
URL=${URL}

# Nginx Configuration
NGINX_PORT=${NGINX_PORT}

# Database Configuration
POSTGRES_USER=${POSTGRES_USER}
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
POSTGRES_DB=${POSTGRES_DB}

# Security
JWT_SECRET=${JWT_SECRET}

# Seed admin password (backend creates the admin user from this on first boot)
SEED_ADMIN_PASSWORD=${SEED_ADMIN_PASSWORD}

# Environment
NODE_ENV=${NODE_ENV}

# Application Version Tracking
APP_VERSION=${APP_VERSION}
BUILD_DATE=${BUILD_DATE}
EOF
    chmod 600 .env

    # Write backend .env
    cat > backend/.env << EOF
#===============================================================================
# TEV2 Backend Configuration
# Generated by install.sh on $(date)
#===============================================================================

# Database Connection (auto-constructed)
DATABASE_URL=${DATABASE_URL}

# Server Configuration
PORT=${BACKEND_PORT}

# Environment
NODE_ENV=${NODE_ENV}

# Security (must match root JWT_SECRET)
JWT_SECRET=${JWT_SECRET}

# Logging
LOG_LEVEL=${LOG_LEVEL}
DEBUG_LOGGING=${DEBUG_LOGGING}
EOF
    chmod 600 backend/.env

    print_success "Environment files created successfully"
    
    # Display summary
    local summary="
URL=${URL}
NGINX_PORT=${NGINX_PORT}
POSTGRES_USER=${POSTGRES_USER}
POSTGRES_DB=${POSTGRES_DB}
NODE_ENV=${NODE_ENV}
BACKEND_PORT=${BACKEND_PORT}
LOG_LEVEL=${LOG_LEVEL}
DEBUG_LOGGING=${DEBUG_LOGGING}
"
    print_config_summary "$summary"
}

#===============================================================================
# CONTAINER BUILD AND RUN
#===============================================================================

build_and_run() {
    print_header "Building and Starting Containers"
    
    # Determine if we need to use sudo for docker commands
    # Check if user can run docker without sudo
    DOCKER_CMD=$(get_docker_cmd)
    if ! $DOCKER_CMD info &> /dev/null 2>&1; then
        print_error "Docker is not running. Please start Docker first."
        if confirm "Start Docker now?" "y"; then
            start_docker_service
            DOCKER_CMD=$(get_docker_cmd)
            if ! $DOCKER_CMD info &> /dev/null 2>&1; then
                print_error "Docker still not accessible"
                exit 1
            fi
        else
            exit 1
        fi
    fi
    
    # Handle database reset if requested — ONLY the postgres volume:
    # down -v would wipe uploads/storage/cloud_backup too while the prompt
    # promises a database reset.
    if [[ "$RESET_DB" == "true" ]]; then
        print_warning "Database reset requested - this will DELETE ALL DATA!"
        if confirm "Are you sure you want to reset the database?" "n"; then
            print_info "Stopping containers and removing the database volume..."
            $DOCKER_CMD compose down
            local compose_project
            compose_project=$($DOCKER_CMD compose config 2>/dev/null | sed -n 's/^name:[[:space:]]*//p' | head -1)
            if [[ -z "$compose_project" ]]; then
                print_error "Could not derive the compose project name - refusing to guess a volume"
                exit 1
            fi
            $DOCKER_CMD volume rm "${compose_project}_postgres_data"
            print_success "Database volume removed (uploads/storage volumes kept)"
        else
            print_info "Database reset cancelled"
            RESET_DB="false"
        fi
    fi
    
    # Stop existing containers if running (but preserve volumes unless reset requested)
    if $DOCKER_CMD compose ps -q 2>/dev/null | grep -q .; then
        print_info "Stopping existing containers..."
        $DOCKER_CMD compose down
    fi
    
    # Start database container first to resolve any failed migrations
    print_info "Starting database container..."
    $DOCKER_CMD compose up -d db
    
    # Wait for database to be ready
    print_info "Waiting for database to be ready..."
    local db_user=$(_get_db_user)
    local db_name=$(_get_db_name)
    local db_attempts=0
    while [[ $db_attempts -lt 30 ]]; do
        if $DOCKER_CMD compose exec -T db pg_isready -U "$db_user" -d "$db_name" > /dev/null 2>&1; then
            print_success "Database is ready"
            break
        fi
        db_attempts=$((db_attempts + 1))
        sleep 1
    done
    
    if [[ $db_attempts -ge 30 ]]; then
        print_error "Database failed to start"
        exit 1
    fi
    
    # Resolve any failed migrations before starting backend
    resolve_failed_migrations
    
    # Build and start remaining containers
    print_step "Building containers (this may take a few minutes)..."
    
    if $DOCKER_CMD compose up -d --build 2>&1 | tee /tmp/docker-build.log; then
        print_success "Containers built successfully"
    else
        print_error "Container build failed. Check /tmp/docker-build.log for details"
        exit 1
    fi
    
    # Wait for services to be healthy
    print_step "Waiting for services to be healthy..."
    wait_for_healthy_services
    
    # Verify migrations for fresh install
    print_step "Verifying database migrations..."
    verify_migrations
    
    # Show status
    print_step "Container status:"
    $DOCKER_CMD compose ps
    
    # Display success message
    display_success_message
}

wait_for_healthy_services() {
    local max_wait=180  # 3 minutes
    local interval=5
    local elapsed=0
    
    # Use the global DOCKER_CMD set in build_and_run
    local docker_cmd="${DOCKER_CMD:-docker}"
    
    while [[ $elapsed -lt $max_wait ]]; do
        # Try JSON format first (Docker Compose v2.17+)
        local unhealthy=0
        local starting=0
        
        local json_output
        json_output=$($docker_cmd compose ps --format json 2>/dev/null) || json_output=""
        
        if [[ -n "$json_output" ]]; then
            unhealthy=$(printf '%s' "$json_output" | grep -c '"Health":"unhealthy"' 2>/dev/null) || unhealthy=0
            starting=$(printf '%s' "$json_output" | grep -c '"Health":"starting"' 2>/dev/null) || starting=0
        fi
        
        # Sanitize variables to ensure they contain only digits
        unhealthy=$(printf '%s' "$unhealthy" | tr -cd '0-9')
        starting=$(printf '%s' "$starting" | tr -cd '0-9')
        unhealthy=${unhealthy:-0}
        starting=${starting:-0}
        
        if [[ "$unhealthy" -eq 0 ]] && [[ "$starting" -eq 0 ]]; then
            # Check if all services are running (fallback to text output)
            local running
            local expected
            running=$($docker_cmd compose ps -q 2>/dev/null | wc -l)
            running=$(printf '%s' "$running" | tr -cd '0-9')
            running=${running:-0}
            
            expected=$($docker_cmd compose config --services 2>/dev/null | wc -l)
            expected=$(printf '%s' "$expected" | tr -cd '0-9')
            expected=${expected:-3}
            
            if [[ "$running" -ge "$expected" ]]; then
                print_success "All services are healthy"
                return 0
            fi
        fi
        
        printf "\r${BLUE}[WAITING]${NC} Elapsed: %ds / %ds   " "$elapsed" "$max_wait"
        sleep "$interval"
        elapsed=$((elapsed + interval))
    done
    
    print_warning "Some services may still be starting. Check status with: $docker_cmd compose ps"
}

display_success_message() {
    local app_url="${URL}:${NGINX_PORT}"
    
    printf '\n'
    printf '%b\n' "${GREEN}${BOLD}========================================${NC}"
    printf '%b\n' "${GREEN}${BOLD}       INSTALLATION COMPLETE!          ${NC}"
    printf '%b\n' "${GREEN}${BOLD}========================================${NC}"
    printf '\n'
    printf '  %b  %b%s%b\n' "${CYAN}Application URL:${NC}" "${BOLD}" "${app_url}" "${NC}"
    printf '  %b  %b%s%b\n' "${CYAN}API URL:${NC}" "${BOLD}" "${app_url}/api" "${NC}"
    printf '\n'
    printf '  %b\n' "${WHITE}Default Credentials:${NC}"
    printf '    Username: %badmin%b\n' "${BOLD}" "${NC}"
    printf '    Password: %b%s%b\n' "${BOLD}" "${SEED_ADMIN_PASSWORD:-<set via SEED_ADMIN_PASSWORD in .env>}" "${NC}"
    printf '\n'
    printf '  %b\n' "${YELLOW}Important:${NC}"
    printf '    - Change the default password after first login\n'
    printf '    - Your JWT secret and database password are stored in .env files\n'
    printf '    - Keep these files secure and do not commit them to version control\n'
    printf '\n'
    printf '  %b\n' "${WHITE}Useful Commands:${NC}"
    printf '    View logs:     %bdocker compose logs -f%b\n' "${BOLD}" "${NC}"
    printf '    Stop services: %bdocker compose down%b\n' "${BOLD}" "${NC}"
    printf '    Restart:       %bdocker compose restart%b\n' "${BOLD}" "${NC}"
    printf '\n'
}

#===============================================================================
# MAIN EXECUTION
#===============================================================================

main() {
    cd "$SCRIPT_DIR"
    
    # Validate we're in the TEV2 project root
    if [[ ! -f "docker-compose.yml" ]]; then
        print_error "docker-compose.yml not found in $SCRIPT_DIR"
        print_info "This script must be run from the TEV2 project root directory."
        exit 1
    fi
    
    # Parse command line arguments
    NON_INTERACTIVE=false
    SKIP_DOCKER=false
    RESTORE_MODE=false
    RESET_DB=false
    
    while [[ $# -gt 0 ]]; do
        case "$1" in
            -h|--help)
                show_help
                ;;
            -n|--non-interactive)
                NON_INTERACTIVE=true
                shift
                ;;
            -v|--verbose)
                VERBOSE=true
                shift
                ;;
            --skip-docker)
                SKIP_DOCKER=true
                shift
                ;;
            --reset-db)
                RESET_DB=true
                shift
                ;;
            --restore-backup)
                RESTORE_MODE=true
                shift
                ;;
            --url)
                CLI_URL="$2"
                shift 2
                ;;
            --nginx-port)
                CLI_NGINX_PORT="$2"
                shift 2
                ;;
            --db-user)
                CLI_DB_USER="$2"
                shift 2
                ;;
            --db-password)
                CLI_DB_PASSWORD="$2"
                shift 2
                ;;
            --db-name)
                CLI_DB_NAME="$2"
                shift 2
                ;;
            --env)
                # shellcheck disable=SC2034 # CLI_ENV is reserved for future use
                CLI_ENV="$2"
                shift 2
                ;;
            *)
                print_error "Unknown option: $1"
                printf 'Use --help for usage information\n'
                exit 1
                ;;
        esac
    done
    
    # Initialise log file (CLI secret values redacted — install.log sits in
    # the repo folder and gets swept into host backups)
    mkdir -p "$(dirname "$LOG_FILE")"
    _log_file "===== TEV2 INSTALL STARTED ====="
    local -a _redacted_args=()
    local _skip_next=0
    for _arg in "$@"; do
        if [[ "$_skip_next" == "1" ]]; then
            _redacted_args+=("***")
            _skip_next=0
            continue
        fi
        case "$_arg" in
            --db-password|--env|--password)
                _redacted_args+=("$_arg")
                _skip_next=1
                ;;
            --db-password=*|--env=*|--password=*)
                _redacted_args+=("${_arg%%=*}=***")
                ;;
            *)
                _redacted_args+=("$_arg")
                ;;
        esac
    done
    _log_file "Arguments: ${_redacted_args[*]}"
    _log_file "Verbose: $VERBOSE"
    _log_file "Non-interactive: $NON_INTERACTIVE"
    
    # Handle restore mode
    if [[ "$RESTORE_MODE" == "true" ]]; then
        restore_from_backup
        exit $?
    fi
    
    # Print banner
    printf '\n'
    printf '%b\n' "${CYAN}${BOLD}+------------------------------------------------------------+${NC}"
    printf '%b\n' "${CYAN}${BOLD}|                    TEV2 INSTALLER                          |${NC}"
    printf '%b\n' "${CYAN}${BOLD}|              Total Evolution POS System                    |${NC}"
    printf '%b\n' "${CYAN}${BOLD}+------------------------------------------------------------+${NC}"
    printf '\n'
    
    if [[ "$NON_INTERACTIVE" == "true" ]]; then
        print_info "Running in non-interactive mode"
    fi
    if [[ "$VERBOSE" == "true" ]]; then
        print_info "Verbose mode enabled (detailed logging to $LOG_FILE)"
    fi
    
    # Detect if this is an upgrade or fresh install
    local current_version
    current_version=$(detect_installed_version)
    local new_version
    new_version=$(get_new_version)
    
    _log_file "Detected installed version: $current_version"
    _log_file "Target version: $new_version"
    
    # Pre-versioning installation (containers/data exist but no version info):
    # route through the full upgrade flow so it gets a database backup, the
    # env merge, and the version-gated data backfills (e.g. consumption
    # ledger). The fresh-install path would skip all of those.
    if [[ "$current_version" == "0.0.0-pre" ]]; then
        print_warning "Pre-versioning installation detected (installed version unknown)."
        print_info "It will be upgraded to $new_version, with a database backup taken first."
        if [[ "$NON_INTERACTIVE" == "true" ]]; then
            print_info "Non-interactive mode: proceeding with upgrade"
            perform_upgrade "$current_version"
            exit $?
        fi
        if confirm "Do you want to upgrade?" "y"; then
            perform_upgrade "$current_version"
            exit $?
        else
            print_info "Upgrade cancelled."
            exit 0
        fi
    fi
    
    if [[ "$current_version" != "0.0.0" ]]; then
        if compare_versions "$current_version" "$new_version"; then
            print_info "Existing installation detected (version: $current_version)"
            print_info "New version available: $new_version"
            
            # In non-interactive mode, default to proceeding with upgrade
            if [[ "$NON_INTERACTIVE" == "true" ]]; then
                print_info "Non-interactive mode: proceeding with upgrade"
                perform_upgrade "$current_version"
                exit $?
            fi
            
            if confirm "Do you want to upgrade?" "y"; then
                perform_upgrade "$current_version"
                exit $?
            else
                print_info "Upgrade cancelled. Use 'docker compose up -d --build' to rebuild without version change"
                exit 0
            fi
        else
            print_info "Installed version ($current_version) is same or newer than target ($new_version)"
            print_info "Use 'docker compose up -d --build' to rebuild without version change"
            
            # If same version but user ran install.sh, offer rebuild
            if [[ "$current_version" == "$new_version" ]] && [[ "$NON_INTERACTIVE" != "true" ]]; then
                if confirm "Would you like to rebuild containers anyway?" "n"; then
                    merge_env_variables
                    $(get_docker_cmd) compose build --no-cache
                    $(get_docker_cmd) compose up -d
                    print_success "Containers rebuilt"
                fi
            fi
            exit 0
        fi
    fi
    
    # Fresh installation
    # But first, check for orphaned signals (partial previous install)
    if detect_previous_installation; then
        print_warning "Signs of a previous installation were detected, but no version information was found."
        print_info "This may be a pre-versioning installation or an incomplete setup."
        if [[ "$NON_INTERACTIVE" != "true" ]]; then
            if ! confirm "Proceed with fresh installation? (Existing data may be preserved in Docker volumes)" "y"; then
                print_info "Installation cancelled"
                exit 0
            fi
        fi
        _log_file "Proceeding with fresh install despite detected previous installation signals"
    fi
    
    print_info "Performing fresh installation..."
    _log_file "Installation type: fresh"
    
    # Execute installation steps
    check_prerequisites
    
    if [[ "$SKIP_DOCKER" == "true" ]]; then
        print_info "Skipping Docker installation (--skip-docker)"
    else
        detect_distro
        install_docker
    fi
    
    configure_environment
    build_and_run
    
    # Save installed version after successful installation
    save_installed_version "$new_version" "fresh" "0.0.0"
    
    _log_file "Fresh installation completed successfully"
    print_success "Installation completed successfully!"
}

# Run main function
main "$@"
