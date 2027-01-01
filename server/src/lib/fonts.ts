// Polices du PDF (DejaVu Sans, licence libre). Côté serveur : chemins de fichiers ; la version HTML autonome remplace ce module.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/fonts');
export function pdfFonts(): { regular: string | ArrayBuffer; bold: string | ArrayBuffer } {
  return { regular: path.join(DIR, 'DejaVuSans.ttf'), bold: path.join(DIR, 'DejaVuSans-Bold.ttf') };
}
