// Pas de limitation réseau nécessaire : l'application ne reçoit aucune requête extérieure.
export default function rateLimit() { return (_req: any, _res: any, next: any) => next(); }
