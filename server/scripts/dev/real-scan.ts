import fs from 'node:fs';
import '../../src/lib/platform-node.js';
import { shutdownOcr } from '../../src/lib/platform-node.js';
import { scanned } from '../../tests/fixtures/sheets2.js';
fs.writeFileSync(process.argv[3], await scanned(fs.readFileSync(process.argv[2]), JSON.parse(process.argv[4] ?? '{"skew":0.5}')));
await shutdownOcr();
