import type { ComponentType } from 'react';
// Points d'extension utilisés uniquement par la version HTML autonome (aucun effet en mode serveur).
export const standalone: { enabled: boolean; BackupPage?: ComponentType; LoginExtra?: ComponentType } = { enabled: false };
