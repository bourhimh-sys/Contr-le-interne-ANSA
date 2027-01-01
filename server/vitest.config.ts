import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    env: { DATABASE_URL: process.env.TEST_DATABASE_URL || 'postgres://club:club_dev_pw@localhost:5432/club_cdg_test', UPLOAD_DIR: './storage/test-uploads', LOGIN_RATE_LIMIT: '1000', CDG_TX_GUARD: '1' },
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
