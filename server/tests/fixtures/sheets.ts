// Feuilles de match FICTIVES pour les tests, dans deux mises en page courantes.
// Elles ne reproduisent pas un formulaire officiel : elles servent à éprouver la lecture.
import PDFDocument from 'pdfkit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FONT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/fonts/DejaVuSans.ttf');
const BOLD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/fonts/DejaVuSans-Bold.ttf');

function render(draw: (d: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve) => {
    const d = new PDFDocument({ size: 'A4', margin: 36, font: FONT });
    d.registerFont('R', FONT); d.registerFont('B', BOLD);
    const chunks: Buffer[] = []; d.on('data', (c) => chunks.push(c)); d.on('end', () => resolve(Buffer.concat(chunks)));
    draw(d); d.end();
  });
}

export const HOME = ['1 BENALI Yassine 12345678', '2 EL AMRANI Youssef 12345679', '3 OUBAHA Hamza 12345680', '4 ZIANI Karim 12345681', '5 AIT LHOU Brahim 12345682',
  '6 IDRISSI Mehdi 12345683', '7 NACIRI Anas 12345684', '8 TAHIRI Omar (C) 12345685', '9 BOUZID Ayoub 12345686', '10 LAHLOU Reda 12345687', '11 SAIDI Ilyas 12345688'];
export const HOME_SUBS = ['12 FARES Adam 12345689', '14 KABBAJ Nabil 12345690', '15 MOUSSAOUI Taha 12345691', '16 RAMI Ismail 12345692'];
export const AWAY = ['1 ALAOUI Sami', '3 BERRADA Ali', '4 CHAKIR Driss', '5 DAOUDI Fouad', '6 ESSAFI Jalal', '7 FILALI Hicham', '8 GHALI Said', '9 HAJJI Nordine', '10 IRAQI Walid', '11 JAMAI Zakaria', '13 KHALFI Imad'];
export const AWAY_SUBS = ['16 LAMRANI Tarik', '17 MANSOURI Hakim'];

/** Mise en page A : deux colonnes (recevant à gauche, visiteur à droite). */
export function sheetTwoColumns(clubName: string) {
  return render((d) => {
    const L = 40, R = 310;
    d.font('B').fontSize(12).text('LIGUE RÉGIONALE DE FOOTBALL (FICTIVE)', L, 36);
    d.fontSize(14).text('FEUILLE DE MATCH', L, 56);
    d.font('R').fontSize(9);
    d.text('Compétition : Championnat Division Amateur 2 - Journée 7', L, 84);
    d.text('Date : 12/10/2026', L, 98); d.text('Heure : 15h30', 200, 98); d.text('Stade : Stade Municipal Exemple', R, 98);
    d.text('Arbitre central : ARBITRE Fictif', L, 112);
    d.text(`Équipe recevante : ${clubName}`, L, 132); d.text('Équipe visiteuse : Olympique Fictif', R, 132);
    d.text('Score final : 2 - 1', L, 146); d.text('Mi-temps : 1 - 0', R, 146);
    d.font('B').text('TITULAIRES', L, 170); d.font('R');
    let y = 186;
    for (let i = 0; i < 11; i++) { d.text(HOME[i], L, y); d.text(AWAY[i], R, y); y += 13; }
    d.font('B').text('REMPLAÇANTS', L, y + 6); d.font('R'); y += 22;
    for (let i = 0; i < 4; i++) { d.text(HOME_SUBS[i], L, y); if (AWAY_SUBS[i]) d.text(AWAY_SUBS[i], R, y); y += 13; }
    d.text('Entraîneur : COACH Fictif', L, y + 4); d.text('Entraîneur : AUTRE Coach', R, y + 4); y += 28;
    d.font('B').text('BUTS', L, y); d.font('R'); y += 15;
    d.text("23' N°9 BOUZID", L, y); d.text("55' N°10 IRAQI", R, y); y += 13;
    d.text("78' N°14 KABBAJ (penalty)", L, y); y += 20;
    d.font('B').text('REMPLACEMENTS', L, y); d.font('R'); y += 15;
    d.text("60' Sortant N°7 Entrant N°14", L, y); d.text("70' Sortant N°11 Entrant N°16", R, y); y += 13;
    d.text("85' Sortant N°9 Entrant N°15", L, y); y += 20;
    d.font('B').text('AVERTISSEMENTS', L, y); d.font('R'); y += 15;
    d.text("40' N°4 ZIANI", L, y); d.text("62' N°5 DAOUDI", R, y); y += 20;
    d.font('B').text('OBSERVATIONS', L, y); d.font('R'); d.text('Néant', L, y + 14);
  });
}

/** Mise en page B : séquentielle (une équipe après l'autre, événements en ligne). */
export function sheetSequential(clubName: string) {
  return render((d) => {
    d.font('B').fontSize(13).text('FEUILLE DE MATCH OFFICIELLE (FICTIVE)');
    d.font('R').fontSize(10).moveDown(0.5);
    d.text('Coupe du Trône Amateur - 1/8 de finale');
    d.text('Date : 5 octobre 2026   Terrain : Terrain Exemple');
    d.text(`Olympique Fictif 1 - 3 ${clubName}`);
    d.moveDown(0.5).font('B').text('Equipe A : Olympique Fictif').font('R');
    for (const p of AWAY) d.text(p);
    d.text('Remplaçants'); for (const p of AWAY_SUBS) d.text(p);
    d.moveDown(0.5).font('B').text(`Equipe B : ${clubName}`).font('R');
    for (const p of HOME) d.text(p.replace(/ \d{8}$/, ''));
    d.text('Remplaçants'); for (const p of HOME_SUBS) d.text(p.replace(/ \d{8}$/, ''));
    d.moveDown(0.5);
    d.text("Buts : Olympique Fictif : HAJJI (12') ; " + `${clubName} : BOUZID (30'), LAHLOU (52'), KABBAJ (88')`);
    d.text('Remplacements :'); d.text(`${clubName} : 65' 14 remplace 7`);
    d.text('Avertissements :'); d.text(`${clubName} : 4 (71')`);
    d.text('Expulsions :'); d.text("Olympique Fictif : 5 (80')");
  });
}
