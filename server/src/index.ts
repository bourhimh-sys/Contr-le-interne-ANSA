import 'dotenv/config';
import './lib/platform-node.js';   // rendu des pages et OCR (modèle français local)
import { createApp } from './app.js';
import { migrate, q } from './db/index.js';
import { runAlerts } from './lib/alerts.js';
import { todayCasablanca } from './lib/kpi-core.js';

const port = Number(process.env.PORT || 3000);
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL manquant (voir .env.example).'); process.exit(1); }

await migrate();
createApp().listen(port, () => console.log(`Application de contrôle de gestion disponible sur http://localhost:${port}`));

// Évaluation périodique des alertes et purge des sessions expirées
async function housekeeping() {
  try {
    await q('DELETE FROM sessions WHERE expires_at < now()');
    for (const c of await q<{ id: number }>('SELECT id FROM clubs')) await runAlerts(c.id, null, todayCasablanca());
  } catch (e) { console.error('Tâche périodique :', e); }
}
setTimeout(housekeeping, 5000);
setInterval(housekeeping, Number(process.env.ALERTS_INTERVAL_MIN || 360) * 60 * 1000);
