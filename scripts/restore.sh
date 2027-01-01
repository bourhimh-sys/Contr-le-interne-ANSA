#!/usr/bin/env bash
# Restauration d'une sauvegarde (base + pièces). ATTENTION : remplace les données de la base cible.
# Usage : DATABASE_URL=... UPLOAD_DIR=... ./scripts/restore.sh backups/club-cdg-AAAAMMJJ-HHMMSS.dump [--yes]
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL manquant}"
DB_FILE="${1:?Fichier .dump à restaurer}"
UPLOAD_DIR="${UPLOAD_DIR:-./server/storage/uploads}"
BASE="${DB_FILE%.dump}"
[ -f "$DB_FILE" ] || { echo "Fichier introuvable : $DB_FILE"; exit 1; }
if [ -f "$BASE.sha256" ]; then (cd "$(dirname "$DB_FILE")" && sha256sum -c "$(basename "$BASE").sha256" --ignore-missing --quiet) || { echo "Empreinte SHA-256 invalide : restauration annulée."; exit 1; }; fi
if [ "${2:-}" != "--yes" ]; then
  read -r -p "Les données actuelles de la base seront remplacées par $DB_FILE. Taper RESTAURER pour confirmer : " ok
  [ "$ok" = "RESTAURER" ] || { echo "Annulé."; exit 1; }
fi
pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction --dbname="$DATABASE_URL" "$DB_FILE"
if [ -f "$BASE-pieces.tar.gz" ]; then mkdir -p "$UPLOAD_DIR"; tar -xzf "$BASE-pieces.tar.gz" -C "$UPLOAD_DIR"; fi
echo "Restauration terminée depuis $DB_FILE. Redémarrez l'application."
