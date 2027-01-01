// Création d'un club (paramétrage initial inclus) et de son administrateur.
import { z } from 'zod';
import { tx } from '../db/index.js';
import { hashPassword } from './http.js';
import { initClub } from './defaults.js';
import { zText } from './crud.js';

const zPassword = z.string().min(10, 'Mot de passe : 10 caractères minimum').regex(/[A-Za-z]/).regex(/\d/, 'Le mot de passe doit contenir un chiffre');

export async function createClubWithAdmin(d: { club_name: string; level: string; admin_email: string; admin_name: string; admin_password: string; is_demo?: boolean }) {
  return tx(async (c) => {
    const club = (await c.query('INSERT INTO clubs(name,level,is_demo) VALUES ($1,$2,$3) RETURNING *', [d.club_name, d.level, d.is_demo ?? false])).rows[0];
    await initClub(club.id, c);
    const u = (await c.query(`INSERT INTO users(club_id,email,full_name,role,password_hash) VALUES ($1,lower($2),$3,'admin',$4) RETURNING id,email,full_name,role`,
      [club.id, d.admin_email, d.admin_name, await hashPassword(d.admin_password)])).rows[0];
    return { club, admin: u };
  });
}
export const clubSchema = z.object({ club_name: zText(150).min(2), level: z.enum(['amateur', 'semi_professionnel', 'professionnel']), admin_email: z.string().email(), admin_name: zText(120).min(2), admin_password: zPassword });

