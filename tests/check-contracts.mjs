// Type-check actual fixture responses against both clients, with strict null
// checking. No generated sources or manual JSON snapshots are needed.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
const root = dirname(process.argv[2]);
const source = Object.assign({}, ...[process.argv[2], resolve(root, 'merged-contracts.json'),
  resolve(root, 'wishlist-contracts.json')].map(file => JSON.parse(readFileSync(file, 'utf8'))));
const frontend = resolve(process.env.E2E_FRONTEND_CONTEXT ?? '../NerdHub-Frontend');
const discord = resolve(process.env.E2E_DISCORD_CONTEXT ?? '../NerdHub-Discord');
const ts = createRequire(frontend + '/package.json')('typescript');
const file = resolve('contract-examples.ts');
const code = [
  'type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> }',
  ...[
    ['detail', frontend, 'game-service', 'GameDetails'],
    ['offline', frontend, 'game-service', 'GameDetails'],
    ['card', frontend, 'game-service', 'CatalogCard'],
    ['manual', frontend, 'game-service', 'CatalogCard'],
    ['lookup', discord, 'game-embed', 'LookupGame'],
    ['shared', discord, 'party', 'SharedResponse'],
    ['selected', frontend, 'game-service', 'GameDetails'],
    ['modded', discord, 'party', 'SharedResponse'],
    ['watch', frontend, 'wishlist', 'PriceWatch'],
    ['deals', frontend, 'wishlist', 'DealPage'],
    ['quotes', frontend, 'quote-service', 'QuoteLibrary'],
  ].map(([key, root, module, type]) => {
    const path = JSON.stringify(root + '/src/lib/' + module + '.ts');
    const actual = JSON.stringify(key === 'lookup' ? source.lookup.game : source[key]);
    return `const ${key} = ${actual} as const
      declare const input_${key}: Mutable<typeof ${key}>
      const verify_${key}: import(${path}).${type} = input_${key}`;
  }),
].join('\n');
const options = {
  strict: true, noEmit: true, module: ts.ModuleKind.ESNext, allowImportingTsExtensions: true,
  moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ESNext, skipLibCheck: true,
};
const host = ts.createCompilerHost(options);
const read = host.readFile;
host.readFile = path => path === file ? code : read(path);
const program = ts.createProgram([file], options, host);
const examples = program.getSourceFile(file);
if (!examples) throw new Error('Contract examples unavailable');
const failures = [...program.getSyntacticDiagnostics(examples), ...program.getSemanticDiagnostics(examples)];
if (failures.length) {
  console.error(ts.formatDiagnostics(failures, host));
  process.exitCode = 1;
} else console.log('Live responses match both TypeScript clients.');
