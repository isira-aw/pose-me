// Vendor tool. Never give this to a customer together with the private key.
//   node tools/licence.mjs keygen <folder outside the repository>
//   node tools/licence.mjs licence --key <private.pem> --shop "Name" --edition offline|online [--branches 1] [--expires 2027-12-31] [--shop-id <id>]
//   node tools/licence.mjs reset --key <private.pem> --shop-id <id> [--user owner] [--days 2]
import { createPrivateKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [command, ...rest] = process.argv.slice(2);
const args = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) args[rest[i].slice(2)] = rest[++i];
const fail = (m) => {
  console.error(m);
  process.exit(1);
};
const signed = (payload) => {
  if (!args.key) fail('--key <private.pem> is required');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(null, Buffer.from(body), createPrivateKey(readFileSync(args.key))).toString('base64url')}`;
};

if (command === 'keygen') {
  if (!rest[0]) fail('Give a folder for the private key');
  const dir = resolve(rest[0]);
  if (dir.startsWith(resolve(import.meta.dirname, '..'))) fail('Keep the private key outside the repository');
  const file = join(dir, 'private.pem');
  if (existsSync(file)) fail(`${file} already exists. A new key would break every licence already issued.`);
  mkdirSync(dir, { recursive: true });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.log(`Private key: ${file}  (back it up; never share it)`);
  console.log(`VENDOR_PUBLIC_KEY = '${publicKey.export({ type: 'spki', format: 'der' }).toString('base64')}'`);
} else if (command === 'licence') {
  if (!args.shop || !['offline', 'online'].includes(args.edition)) fail('--shop and --edition offline|online are required');
  if (args.edition === 'online' && !/^\d{4}-\d{2}-\d{2}$/.test(args.expires ?? '')) fail('Online licences need --expires YYYY-MM-DD');
  const shopId = args['shop-id'] ?? randomUUID();
  console.error(`Shop id (keep it for renewals): ${shopId}`);
  console.log(signed({
    type: 'licence', shopId, shopName: args.shop, edition: args.edition,
    branches: args.edition === 'offline' ? 1 : Number(args.branches ?? 1),
    expires: args.edition === 'offline' ? null : args.expires,
    issuedAt: new Date().toISOString(),
  }));
} else if (command === 'reset') {
  if (!args['shop-id']) fail('--shop-id is required');
  const expires = new Date(Date.now() + Number(args.days ?? 2) * 86400_000).toISOString().slice(0, 10);
  console.log(signed({ type: 'reset', shopId: args['shop-id'], username: (args.user ?? 'owner').toLowerCase(), expires, id: randomUUID() }));
} else {
  fail('Commands: keygen, licence, reset');
}
