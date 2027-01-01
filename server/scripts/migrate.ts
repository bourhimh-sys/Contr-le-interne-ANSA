import 'dotenv/config';
import { migrate, pool } from '../src/db/index.js';
await migrate();
await pool.end();
