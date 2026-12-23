import { config } from 'dotenv';
config({ path: '.env.local' });
config();

import { seedDatabase } from './seed-base';

seedDatabase(process.env.DATABASE_URL).catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
