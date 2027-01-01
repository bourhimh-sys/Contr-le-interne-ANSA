// Création d'un club réel et de son administrateur en ligne de commande.
// Usage : npm run create-club -- --name "Nom du club" --level amateur --email admin@club.ma --admin "Prénom Nom"
// Le mot de passe est lu dans la variable ADMIN_PASSWORD (jamais en argument, pour ne pas apparaître dans l'historique).
import 'dotenv/config';
import { pool, migrate } from '../src/db/index.js';
import { createClubWithAdmin } from '../src/app.js';

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const name = arg('name'), email = arg('email'), admin = arg('admin') ?? 'Administrateur', level = arg('level') ?? 'amateur';
const password = process.env.ADMIN_PASSWORD;
if (!name || !email || !password) {
  console.error('Usage : ADMIN_PASSWORD=... npm run create-club -- --name "Club" --email admin@club.ma [--admin "Nom"] [--level amateur|semi_professionnel|professionnel]');
  process.exit(1);
}
if (password.length < 10 || !/\d/.test(password)) { console.error('Mot de passe : 10 caractères minimum dont un chiffre.'); process.exit(1); }
await migrate(false);
const r = await createClubWithAdmin({ club_name: name, level, admin_email: email, admin_name: admin, admin_password: password });
console.log(`Club « ${r.club.name} » créé (id ${r.club.id}). Administrateur : ${r.admin.email}`);
await pool.end();
