# Mettre l'application en ligne sur DigitalOcean

Méthode : un serveur virtuel (Droplet) Ubuntu avec Docker. PostgreSQL, l'application et le proxy HTTPS (Caddy)
tournent dans des conteneurs sur ce serveur ; les données et les pièces jointes restent sur son disque.

> Pourquoi pas App Platform ? Son disque est effacé à chaque redéploiement : les pièces justificatives déposées
> dans l'application seraient perdues. Le Droplet garde tout.

## 1. Créer le Droplet

Create → Droplets :
- Région : **Frankfurt** (FRA1) ou Amsterdam, les plus proches du Maroc.
- Image : **Ubuntu 24.04 LTS**, onglet Marketplace → **Docker on Ubuntu** (Docker déjà installé).
- Taille : Basic, Regular, **2 Go de RAM** (1 Go est trop juste pour construire l'application).
- Authentification : clé SSH (recommandé) ou mot de passe fort.
- Cocher **Backups** (sauvegarde automatique du serveur, payante en plus).

Notez l'adresse IP du Droplet (ex. `164.90.12.34`).

## 2. Adresse web (HTTPS obligatoire)

La connexion n'est acceptée qu'en HTTPS (cookie de session sécurisé).
- **Avec un nom de domaine** (ex. `gestion.najahsouss.ma`) : chez le registraire, créer un enregistrement **A**
  qui pointe vers l'IP du Droplet.
- **Sans nom de domaine, pour commencer** : utiliser `164-90-12-34.sslip.io` (l'IP avec des tirets) ;
  ce nom pointe automatiquement vers l'IP et reçoit un certificat gratuit.

## 3. Installer l'application

Se connecter au serveur : Droplet → **Console** (dans le navigateur), ou `ssh root@164.90.12.34`.

```bash
# Pare-feu : SSH, HTTP, HTTPS uniquement
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable

# Récupérer le projet (dépôt privé : utiliser un jeton GitHub « fine-grained » en lecture comme mot de passe)
git clone https://github.com/bourhimh-sys/Contr-le-interne-ANSA.git /opt/club-cdg
cd /opt/club-cdg

# Réglages : mot de passe de la base généré au hasard + adresse web
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" > .env
echo "DOMAIN=gestion.najahsouss.ma" >> .env        # ou 164-90-12-34.sslip.io
chmod 600 .env
mkdir -p backups && chown 10001 backups

# Construire et démarrer (5 à 10 minutes la première fois)
docker compose -f docker-compose.yml -f docker-compose.caddy.yml up -d --build
docker compose logs -f app        # attendre « Application … disponible », puis Ctrl+C
```

## 4. Les données

**Cas A : repartir des données de la version autonome (recommandé si vous avez déjà saisi des données)**
1. Dans la version autonome : menu Sauvegarde locale → télécharger la sauvegarde (`.tar.gz`).
2. L'envoyer sur le serveur (depuis votre ordinateur) : `scp sauvegarde.tar.gz root@164.90.12.34:/opt/club-cdg/`
3. Sur le serveur, **avant de créer un club** (la base doit être vide) :
```bash
cd /opt/club-cdg
docker compose cp sauvegarde.tar.gz app:/tmp/sauvegarde.tar.gz
docker compose exec app npx tsx scripts/import-autonome.ts /tmp/sauvegarde.tar.gz
```
Le rapport affiché compare chaque table ; les comptes utilisateurs et mots de passe restent les mêmes.

**Cas B : base neuve**
```bash
docker compose exec -e ADMIN_PASSWORD='UnMotDePasseLong2027' app \
  npx tsx scripts/create-club.ts --name "NAJAH SOUSS" --email votre@adresse.ma --admin "Hassan Bourhim"
```

Ouvrir ensuite `https://gestion.najahsouss.ma` (ou l'adresse sslip.io) et se connecter.

## 5. Sauvegarde quotidienne

```bash
crontab -e
# ajouter la ligne :
0 2 * * * cd /opt/club-cdg && docker compose exec -T app bash -c 'BACKUP_DIR=/app/backups /app/scripts/backup.sh' >> /var/log/club-cdg-backup.log 2>&1
```
Les sauvegardes (base + pièces jointes, 30 jours) sont dans `/opt/club-cdg/backups`. Copiez-en
régulièrement une hors du serveur : `scp root@164.90.12.34:/opt/club-cdg/backups/* .`

## 6. Mettre à jour l'application

```bash
cd /opt/club-cdg
docker compose exec -T app bash -c 'BACKUP_DIR=/app/backups /app/scripts/backup.sh'   # sauvegarde avant
git pull
docker compose -f docker-compose.yml -f docker-compose.caddy.yml up -d --build
```
Les mises à jour de la base s'appliquent automatiquement au démarrage.

## En cas de problème

- `docker compose ps` : les trois services doivent être « running ».
- `docker compose logs app` / `docker compose logs caddy` : erreurs de l'application / du certificat
  (un certificat échoue si le nom de domaine ne pointe pas encore vers l'IP : attendre la propagation DNS).
