// Jeu de démonstration — DONNÉES ENTIÈREMENT FICTIVES. Usage : npm run seed [-- --reset]
import 'dotenv/config';
import { pool, migrate } from '../src/db/index.js';
import { seedDemo } from '../src/lib/demo.js';

const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'Demo2026club';
await migrate(false);
const r = await seedDemo(DEMO_PASSWORD, process.argv.includes('--reset'));
if (!r.created) console.log('Club de démonstration déjà présent (utilisez --reset pour le recréer).');
else {
  console.log(`Club de démonstration créé (id ${r.clubId}). Comptes : admin@demo.club, president@demo.club, dg@demo.club, finance@demo.club, sport@demo.club, formation@demo.club, administratif@demo.club, auditeur@demo.club, responsable_store@demo.club, magasinier@demo.club, vendeur@demo.club`);
  console.log(`Mot de passe de démonstration : ${DEMO_PASSWORD}`);
}
await pool.end();
