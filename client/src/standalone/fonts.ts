// Polices DejaVu embarquées dans le fichier HTML (remplace server/src/lib/fonts.ts).
import regularB64 from '../../../server/assets/fonts/DejaVuSans.ttf?inline';
import boldB64 from '../../../server/assets/fonts/DejaVuSans-Bold.ttf?inline';
const toBuf = (dataUrl: string) => { const b = atob(dataUrl.split(',')[1]); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
let cache: { regular: ArrayBuffer; bold: ArrayBuffer } | null = null;
export function pdfFonts() { return (cache ??= { regular: toBuf(regularB64), bold: toBuf(boldB64) }); }
