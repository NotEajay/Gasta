import { randomBytes } from 'node:crypto';

const respondentCode = process.argv[2]?.trim().toLowerCase();
if (process.argv.length !== 3 || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(respondentCode ?? '')) {
  console.error('Usage: node scripts/create-tester-account.mjs <respondent-code> (for example, r001)');
  process.exit(1);
}

const projectUrl = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!projectUrl || !serviceKey) {
  console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in your local environment.');
  process.exit(1);
}

const email = `gasta-tester-${respondentCode}@example.com`;
const password = `Gt9!${randomBytes(18).toString('base64url')}`;

try {
  const endpoint = new URL('/auth/v1/admin/users', projectUrl);
  if (endpoint.protocol !== 'https:') {
    throw new Error('SUPABASE_URL must use HTTPS.');
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email,
      password,
      // Supabase requires confirmation to enable password sign-in. This alias
      // has no mailbox, and GasTa tracks tester access separately.
      email_confirm: true,
      app_metadata: { gasta_tester: true },
      user_metadata: { full_name: `Tester ${respondentCode.toUpperCase()}` },
    }),
  });

  const result = await response.json();
  if (!response.ok) {
    if (result.error_code === 'email_exists' || result.error_code === 'user_already_exists') {
      throw new Error(`A login already exists for ${respondentCode}. Use a different respondent code.`);
    }
    throw new Error(`Supabase rejected account creation (HTTP ${response.status}).`);
  }
  if (!result.id) {
    throw new Error('Supabase did not return the new account ID. Check the user list before retrying.');
  }

  console.log(`Login: ${email}\nPassword: ${password}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
