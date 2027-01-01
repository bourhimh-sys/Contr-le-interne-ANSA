// Environnement minimal de type Node pour exécuter le code serveur dans le navigateur.
import { Buffer } from 'buffer';
const g = globalThis as any;
g.Buffer = g.Buffer || Buffer;
g.global = g.global || g;
g.process = g.process || {
  env: { SESSION_HOURS: '720' },
  cwd: () => '/',
  platform: 'browser',
  version: 'v22.0.0',
  versions: {},
  nextTick: (f: (...a: any[]) => void, ...a: any[]) => queueMicrotask(() => f(...a)),
};
