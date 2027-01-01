// Le stockage des pièces justificatives passe par la base locale (voir attachments.ts) : aucun accès disque.
const unsupported = () => { throw new Error('Accès fichier indisponible dans la version autonome.'); };
export const mkdirSync = () => undefined;
export const existsSync = () => false;
export const writeFileSync = unsupported;
export const readFileSync = unsupported;
export const readdirSync = () => [];
export default { mkdirSync, existsSync, writeFileSync, readFileSync, readdirSync };
