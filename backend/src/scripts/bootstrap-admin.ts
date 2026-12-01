import 'dotenv/config';
import { prisma } from '../config/prisma.ts';
import { syncAdminCredentialsFromEnvironment } from '../modules/auth/admin-credentials.ts';

async function main() {
  const result = await syncAdminCredentialsFromEnvironment();
  if (result === 'disabled') throw new Error('Set ADMIN_LOGIN_EMAIL and ADMIN_LOGIN_PASSWORD in backend/.env.');
  console.log(JSON.stringify({ level: 'info', event: 'admin_credentials_synced', result }));
}

main()
  .catch(() => {
    console.error('Admin credential sync failed. Check the Admin env values and database connection.');
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
