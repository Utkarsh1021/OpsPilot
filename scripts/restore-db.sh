#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <backup-file.sql.gz>"
  exit 2
fi

BACKUP_FILE="$1"
if [ ! -f "$BACKUP_FILE" ]; then
  echo "Backup file not found: $BACKUP_FILE"
  exit 1
fi

CONTAINER_NAME="${OPSPILOT_DB_CONTAINER:-opspilot-platform-postgres}"
DB_NAME="${OPSPILOT_DB_NAME:-opspilot_platform}"
DB_USER="${OPSPILOT_DB_USER:-opspilot}"

echo "Restoring '${BACKUP_FILE}' into database '${DB_NAME}' inside container '${CONTAINER_NAME}'..."
gunzip -c "$BACKUP_FILE" | docker exec -i "$CONTAINER_NAME" psql -U "$DB_USER" -d "$DB_NAME"
echo "Database restore completed."
