// Direct Upload API: cf currently exposes deployments but not the asset uploader.
// https://developers.cloudflare.com/api/resources/pages/subresources/assets/
import { appendFile, readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const project = 'volleyball-scoreboard-results';
const account = process.env.CLOUDFLARE_ACCOUNT_ID || '5f380893b69ce820eb3ef47ef9735a65';
const root = path.resolve('dist-public');
const types = { '.html':'text/html', '.js':'application/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.woff':'font/woff', '.woff2':'font/woff2', '.png':'image/png', '.json':'application/json' };
const files = [];
async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(full);
    else if (entry.isFile()) {
      const content = await readFile(full);
      const contentType = types[path.extname(entry.name)] || 'application/octet-stream';
      const key = createHash('sha256').update(contentType).update('\0').update(content).digest('hex').slice(0,32);
      files.push({ name: '/' + path.relative(root,full).split(path.sep).join('/'), key, value: content.toString('base64'), base64: true, metadata: { contentType } });
    }
  }
}
const indexHtml = await readFile(path.join(root,'index.html'));
await walk(root);
if (!process.argv.includes('--upload')) {
  console.log(`Dry run: ${files.length} static files from dist-public to ${project}.pages.dev; no API requests.`);
  process.exit(0);
}
let token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) {
  // Reuse the cf session only in memory. Never write or print credentials.
  const configFile = process.env.CF_AUTH_CONFIG || path.join(homedir(),'Library/Preferences/cloudflare/config/default.json');
  let config = JSON.parse(await readFile(configFile,'utf8'));
  if (Date.parse(config.expiration_time) <= Date.now() && !process.env.CF_AUTH_CONFIG) {
    console.log('Refreshing the expired Cloudflare session with cf…');
    try {
      // Let the official CLI rotate and persist its own OAuth credentials.
      // Suppress CLI output: the uploader never prints authentication details.
      execFileSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
        ['--package=cf@1.0.0-beta.28','dlx','cf','auth','whoami'],
        { stdio: 'ignore', timeout: 60_000 });
      config = JSON.parse(await readFile(configFile,'utf8'));
    } catch {
      throw new Error('Cloudflare session could not be refreshed. Run pnpm --package=cf@1.0.0-beta.28 dlx cf auth login, then retry site:pages:deploy.');
    }
  }
  if (!Number.isFinite(Date.parse(config.expiration_time)) || Date.parse(config.expiration_time) <= Date.now()) {
    throw new Error('Cloudflare session expired. Renew the selected cf profile with cf auth login, then retry site:pages:deploy.');
  }
  token = config.oauth_token;
}
if (!token) throw new Error('Authenticate with cf or provide CLOUDFLARE_API_TOKEN locally.');
async function api(endpoint, { method='GET', body, bearer=token } = {}) {
  const form = body instanceof FormData;
  const response = await fetch(`https://api.cloudflare.com/client/v4${endpoint}`, {
    method, headers: { Authorization: `Bearer ${bearer}`, ...(!form && body ? { 'Content-Type':'application/json' } : {}) },
    ...(body ? {body: form ? body : JSON.stringify(body)} : {}), signal: AbortSignal.timeout(90_000),
  });
  const data = await response.json();
  if (!response.ok || !data.success) throw new Error(`Cloudflare ${response.status}: ${(data.errors || []).map(error => error.message).join('; ')}`);
  return data.result;
}
const base = `/accounts/${account}/pages/projects/${project}`;
const info = await api(base);
if (info.production_branch !== 'public' || info.source) throw new Error('Expected the dedicated Direct Upload project and public production branch.');
const commit = process.env.GITHUB_SHA;
const publicUrl = `https://${info.subdomain}`;
if (commit && !/^[a-f0-9]{40}$/.test(commit)) throw new Error('Invalid GitHub commit SHA.');

async function waitForDeployment(id) {
  const deadline = Date.now() + 180_000;
  do {
    const deployment = await api(`${base}/deployments/${id}`);
    const { name, status } = deployment.latest_stage;
    if (['failure', 'canceled'].includes(status)) return deployment;
    if (name === 'deploy' && status === 'success') return deployment;
    await delay(3_000);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for Pages deployment ${id}.`);
}

if (commit) {
  const [latest] = await api(`${base}/deployments?env=production&per_page=1`);
  if (latest) await waitForDeployment(latest.id);
}
const { jwt } = await api(`${base}/upload-token`);
const hashes = [...new Set(files.map(file=>file.key))];
const missing = new Set(await api('/pages/assets/check-missing', {method:'POST',body:{hashes},bearer:jwt}));
const pending = [...new Map(files.filter(file=>missing.has(file.key)).map(({name,...file})=>[file.key,file])).values()];
for (let index=0; index<pending.length; index+=10) {
  await api('/pages/assets/upload',{method:'POST',body:pending.slice(index,index+10),bearer:jwt});
}
await api('/pages/assets/upsert-hashes',{method:'POST',body:{hashes},bearer:jwt});
const form = new FormData();
form.set('branch','public');
if (commit) form.set('commit_hash', commit);
form.set('manifest', JSON.stringify(Object.fromEntries(files.map(file=>[file.name,file.key]))));
form.set('_headers',new Blob([await readFile(path.join(root,'_headers'))],{type:'text/plain'}),'_headers');
const deployment = await api(`${base}/deployments`,{method:'POST',body:form});
console.log(`Deployment created: ${deployment.id}`);
console.log(`Public URL: ${publicUrl}`);
console.log(`Deployment URL: ${deployment.url}`);

if (commit) {
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) await appendFile(summaryFile, `\n### Cloudflare Pages\n\n- Deployment: \`${deployment.id}\`\n- Production: ${publicUrl}\n`);
  const published = await waitForDeployment(deployment.id);
  if (published.environment !== 'production' || published.latest_stage.status !== 'success' ||
      published.deployment_trigger?.metadata?.commit_hash !== commit) {
    throw new Error(`Pages deployment ${deployment.id} did not publish commit ${commit} to production.`);
  }
  const deadline = Date.now() + 90_000;
  do {
    try {
      const live = await fetch(`${publicUrl}/?release=${commit}`, { signal: AbortSignal.timeout(10_000) });
      if (live.ok && indexHtml.equals(Buffer.from(await live.arrayBuffer()))) {
        console.log(`Production URL is serving the exact index.html built for ${commit}.`);
        if (summaryFile) await appendFile(summaryFile, '- Production URL verified against the deployed build.\n');
        break;
      }
    } catch (error) {
      console.warn(`Production check will retry: ${error.message}`);
    }
    if (Date.now() >= deadline) throw new Error('Production URL is not serving the expected build.');
    await delay(3_000);
  } while (true);
}
