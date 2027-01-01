#!/usr/bin/env bash
# Sauvegarde de la base PostgreSQL et des pièces justificatives.
# Usage : DATABASE_URL=... UPLOAD_DIR=... BACKUP_DIR=... ./scripts/backup.sh
# Planification conseillée (cron, tous les jours à 2 h) : 0 2 * * * cd /opt/club-cdg && ./scripts/backup.sh >> /var/log/club-cdg-backup.log 2>&1
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL manquant}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
UPLOAD_DIR="${UPLOAD_DIR:-./server/storage/uploads}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
STAMP="$(TZ=Africa/Casablanca date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"
DB_FILE="$BACKUP_DIR/club-cdg-$STAMP.dump"
FILES_FILE="$BACKUP_DIR/club-cdg-$STAMP-pieces.tar.gz"

pg_dump --format=custom --no-owner --no-privileges --file="$DB_FILE" "$DATABASE_URL"
if [ -d "$UPLOAD_DIR" ]; then tar -czf "$FILES_FILE" -C "$UPLOAD_DIR" .; fi
sha256sum "$DB_FILE" ${FILES_FILE:+$( [ -f "$FILES_FILE" ] && echo "$FILES_FILE")} > "$BACKUP_DIR/club-cdg-$STAMP.sha256"
chmod 600 "$BACKUP_DIR"/club-cdg-"$STAMP"*

# Vérification de lisibilité de l'archive
pg_restore --list "$DB_FILE" > /dev/null
find "$BACKUP_DIR" -name 'club-cdg-*' -mtime "+$RETENTION_DAYS" -delete
echo "Sauvegarde OK : $DB_FILE $( [ -f "$FILES_FILE" ] && echo "+ $FILES_FILE")"
