// Comptes rendus de réunion FICTIFS pour les tests (aucun lien avec un club réel).
import PDFDocument from 'pdfkit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FONTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/fonts');

export const PV1 = `PROCÈS-VERBAL DE LA RÉUNION DU COMITÉ DIRECTEUR
Date : 15/09/2026
Lieu : Siège du club (fictif)
Présents : M. Alaoui (président), Mme Bennani (trésorière), M. Chraibi (secrétaire général), M. Daoudi (directeur sportif)
Excusés : M. El Fassi
Ordre du jour : budget de la saison, centre de formation, sécurité du stade, partenariats.

1. Budget de la saison
Le trésorier présente l'exécution budgétaire du premier trimestre. Les dépenses de déplacement dépassent les prévisions.
Le comité directeur approuve à l'unanimité le budget révisé de la saison 2026-2027.
Le comité décide de plafonner les frais de déplacement de l'équipe première à 120 000 MAD pour la phase aller.
Mme Bennani est chargée de préparer un état mensuel des dépenses de déplacement avant le 30/10/2026.

2. Centre de formation
Il est proposé de recruter un deuxième éducateur pour les U15.
Une réflexion est engagée sur la création d'une section féminine.
Le manque de terrains d'entraînement disponibles pour les jeunes est un problème récurrent.

3. Sécurité du stade
Le retard de la mise aux normes de l'éclairage pourrait entraîner une interdiction de jouer à domicile.
M. Chraibi devra contacter la commune pour les travaux d'éclairage.

4. Partenariats
Le comité valide la reconduction du contrat de sponsoring maillot pour un montant de 350 000 MAD, sous réserve de validation du comité lors de l'assemblée générale.
Il faudrait envisager un partenariat avec une clinique de la ville.

Secrétaire de séance : M. Chraibi`;

export const PV2 = `PROCÈS-VERBAL DE LA RÉUNION DU COMITÉ DIRECTEUR
Date : 20/10/2026
Présents : M. Alaoui, Mme Bennani, M. Chraibi, M. Daoudi

1. Suivi des décisions
L'état mensuel des dépenses de déplacement a été réalisé et présenté par Mme Bennani.
Les travaux d'éclairage avec la commune sont reportés au mois de janvier faute de financement.
Le plafonnement des frais de déplacement de l'équipe première est maintenu.

2. Formation
Le problème de terrains d'entraînement pour les jeunes persiste.
Le comité décide de louer un terrain synthétique deux soirs par semaine pour les U15 et les U17.

Secrétaire de séance : M. Chraibi`;

export function minutesPdf(text: string, opts: { pages?: boolean } = {}): Promise<Buffer> {
  return new Promise((resolve) => {
    const d = new PDFDocument({ size: 'A4', margin: 50, font: path.join(FONTS, 'DejaVuSans.ttf') });
    const chunks: Buffer[] = []; d.on('data', (c) => chunks.push(c)); d.on('end', () => resolve(Buffer.concat(chunks)));
    d.fontSize(10);
    const parts = opts.pages ? text.split('\n3. ') : [text];
    parts.forEach((p, i) => { if (i) { d.addPage(); d.text('3. ' + p); } else d.text(p); });
    d.end();
  });
}

/** DOCX minimal (WordprocessingML) construit avec JSZip, un paragraphe par ligne. */
export async function minutesDocx(text: string): Promise<Buffer> {
  const JSZip = (await import('jszip')).default;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = text.split('\n').map((l) => `<w:p><w:r><w:t xml:space="preserve">${esc(l)}</w:t></w:r></w:p>`).join('');
  const z = new JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  z.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  z.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  return z.generateAsync({ type: 'nodebuffer' });
}
