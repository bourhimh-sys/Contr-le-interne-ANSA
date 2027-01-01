// Fichier envoyé par l'interface : déjà extrait du FormData par le pont fetch (req.__files).
function multer() {
  return { single: (field: string) => (req: any, _res: any, next: any) => { req.file = req.__files?.[field]; next(); } };
}
multer.memoryStorage = () => ({});
export default multer;
