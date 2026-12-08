#!/usr/bin/env bash
set -euo pipefail

CONTAINER_NAME="${OPSPILOT_DB_CONTAINER:-opspilot-platform-postgres}"
DB_NAME="${OPSPILOT_DB_NAME:-opspilot_platform}"
DB_USER="${OPSPILOT_DB_USER:-opspilot}"
BACKUP_DIR="${1:-./backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
S3_URI="${OPSPILOT_BACKUP_S3_URI:-}"

mkdir -p "$BACKUP_DIR"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/opspilot_platform_${TIMESTAMP}.sql.gz"

echo "Creating compressed PostgreSQL backup from container '${CONTAINER_NAME}'..."
docker exec "$CONTAINER_NAME" pg_dump -U "$DB_USER" -d "$DB_NAME" --clean --if-exists | gzip > "$OUT_FILE"
chmod 600 "$OUT_FILE"
gzip -t "$OUT_FILE"
echo "Backup verified and saved to: $OUT_FILE"

if [ -n "$S3_URI" ] && command -v aws >/dev/null 2>&1; then
  aws s3 cp "$OUT_FILE" "${S3_URI%/}/$(basename "$OUT_FILE")" --only-show-errors
  echo "Uploaded backup to ${S3_URI%/}/$(basename "$OUT_FILE")"
fi

find "$BACKUP_DIR" -maxdepth 1 -type f -name 'opspilot_platform_*.sql.gz' -mtime +"$RETENTION_DAYS" -delete
