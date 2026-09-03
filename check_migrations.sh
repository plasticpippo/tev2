#!/bin/bash
set -e

echo "=== Recent migrations ==="
docker exec assopos_backend psql -h db -U assopos_user -d assopos -c "SELECT * FROM _prisma_migrations ORDER BY finished_at DESC LIMIT 10;"

echo -e "\n=== Specific migration check ==="
docker exec assopos_backend psql -h db -U assopos_user -d assopos -c "SELECT * FROM _prisma_migrations WHERE migration_name = '20260406100000_add_receipt_generation_fields';"

echo -e "\n=== Migration file check ==="
ls -la backend/prisma/migrations/ | grep "20260406100000_add_receipt_generation_fields"

# Lint: migration directory names must be <14-digit-timestamp>_<lowercase_snake_case>
echo 
=== Migration name lint ===
lint_fail=0
for dir in backend/prisma/migrations/[0-9]*; do
  name=$(basename $dir)
  case $name in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]_[a-z0-9_]*)
      # also reject trailing/leading/double underscores smuggled in by the glob
      case $name in
        *_|__*) echo BAD: $name; lint_fail=1 ;;
      esac
      ;;
    *) echo BAD: $name; lint_fail=1 ;;
  esac
done
if [ $lint_fail -eq 0 ]; then echo All migration names OK; fi
exit $lint_fail
