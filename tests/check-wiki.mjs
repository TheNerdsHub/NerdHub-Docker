// Check a local GitHub wiki checkout against the sources and their running OpenAPI fixture.
// No network access or deployment credentials are needed.
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';

const [wiki, openapi] = process.argv.slice(2);
if (!wiki || !openapi) {
  console.error('Usage: node tests/check-wiki.mjs <wiki-checkout> <openapi.json>');
  process.exit(2);
}
const sibling = name => resolve(import.meta.dirname, '../../NerdHub-' + name);
const frontend = process.env.E2E_FRONTEND_CONTEXT ?? sibling('Frontend');
const discord = process.env.E2E_DISCORD_CONTEXT ?? sibling('Discord');
const backend = process.env.E2E_BACKEND_CONTEXT ?? sibling('Backend');
const sources = { Frontend: frontend, Backend: backend, Discord: discord, Docker: resolve(import.meta.dirname, '..') };
const read = file => readFileSync(file, 'utf8');
const failures = new Set();
function compare(label, expected, actual) {
  for (const item of expected) if (!actual.has(item)) failures.add('Missing ' + label + ' · ' + item);
  for (const item of actual) if (!expected.has(item)) failures.add('Stale ' + label + ' · ' + item);
}

const pages = new Map(globSync('*.md', { cwd: wiki }).map(file => [file.slice(0, -3), read(resolve(wiki, file))]));
for (const page of ['Home', '_Sidebar', 'Discord-commands', 'API-reference']) {
  if (!pages.has(page)) throw new Error('Missing wiki page ' + page);
}
const imageRoot = 'https://raw.githubusercontent.com/wiki/TheNerdsHub/NerdHub-Docker/images/';
const images = new Set(globSync('images/**/*', { cwd: wiki }).map(path => path.split(sep).join('/')));
for (const [name, text] of pages) {
  const links = new Set();
  for (const [, alt, url] of text.matchAll(/\[([^\]]*)\]\(([^)\s]+)\)/g)) {
    const source = url.match(/^https:\/\/github\.com\/TheNerdsHub\/NerdHub-(\w+)\/(?:blob|tree)\/main\/([^#?]+)/);
    if (source) {
      const [, repo, path] = source;
      if (!Object.hasOwn(sources, repo) || path.split('/').includes('..') || !existsSync(resolve(sources[repo], path))) {
        failures.add(name + ' · missing repository path ' + url);
      }
    } else if (url.startsWith(imageRoot)) {
      const file = 'images/' + url.slice(imageRoot.length);
      if (!alt.trim() || !images.has(file)) failures.add(name + ' · missing image or alt text for ' + file);
    } else if (!url.includes('://') && !url.startsWith('#')) {
      const page = url.split('#')[0];
      if (!pages.has(page)) failures.add(name + ' · missing page ' + page);
      links.add(page);
    }
  }
  if (name === 'Home' || name === '_Sidebar') {
    for (const page of pages.keys()) {
      if (!page.startsWith('_') && page !== name && !links.has(page)) failures.add(name + ' · no link to ' + page);
    }
  }
}

const routes = new Set();
for (const file of globSync('**/+page.{svelte,ts}', { cwd: resolve(frontend, 'src/routes') })) {
  const path = dirname(file).split(sep).join('/');
  routes.add(path === '.' ? '/' : '/' + path.replaceAll('[', '{').replaceAll(']', '}'));
}
const text = [...pages.values()].join('\n');
if (!routes.size) throw new Error('No SvelteKit routes found in ' + frontend);
for (const route of routes) if (!text.includes('`' + route + '`')) failures.add('Missing web route · ' + route);

const commands = new Set();
const commandRoot = resolve(discord, 'src/commands');
for (const file of globSync('**/*.ts', { cwd: commandRoot })) {
  const name = read(resolve(commandRoot, file)).match(/new SlashCommandBuilder\(\)\s*\.setName\(['"]([^'"]+)['"]\)/);
  if (name) commands.add(name[1]);
}
if (!commands.size) throw new Error('No slash commands found in ' + commandRoot);
const documentedCommands = new Set([...pages.get('Discord-commands').matchAll(/^\| `\/([\w-]+)[` ]/gm)].map(m => m[1]));
compare('Discord command', commands, documentedCommands);

// Keep methods and permissions separate so a change to one method on a shared path is visible.
const operations = new Set();
for (const [path, entry] of Object.entries(JSON.parse(read(openapi)).paths)) {
  for (const method of Object.keys(entry)) {
    if (/^(get|put|post|delete|patch|head|options|trace)$/.test(method)) operations.add(method.toUpperCase() + ' ' + path);
  }
}
if (!operations.size) throw new Error('No operations found in ' + openapi);
const roles = { public: 'Public', session: 'Member', admin: 'Admin', bot: 'Bot',
  'member-bot': 'Member or bot', 'admin-bot': 'Admin or bot' };
const contract = read(resolve(backend, 'Tests/Endpoints/EndpointContractTests.cs'));
const access = new Map();
for (const [, method, path, role] of contract.matchAll(/\{ "([A-Z]+)", "(\/api\/[^"]+)", "([^"]+)",/g)) {
  access.set(method + ' ' + path, roles[role]);
}
const documented = new Set();
for (const [, methods, path, cell] of pages.get('API-reference').matchAll(/^\| ([A-Z, ]+) \| `(\/api\/.*?)` \| ([^|]+) \|/gm)) {
  const permissions = cell.split('<br>');
  for (const method of methods.split(', ')) {
    const key = method + ' ' + path;
    const role = permissions.length === 1 ? cell : permissions.find(item => item.startsWith(method + ' '))?.slice(method.length + 1);
    if (documented.has(key)) failures.add('Duplicate API entry · ' + key);
    if (!access.has(key) || !role || access.get(key) !== role) failures.add('Check API permission · ' + key);
    documented.add(key);
  }
}
compare('API operation', operations, documented);
if (failures.size) {
  console.error([...failures].join('\n'));
  process.exitCode = 1;
} else {
  console.log('Wiki verified · %d pages plus sidebar, %d routes, %d commands and %d API operations with permissions.',
    pages.size - 1, routes.size, commands.size, operations.size);
}
