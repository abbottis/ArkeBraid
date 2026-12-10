import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const normalizeText = (text) =>
  text
    .replaceAll('\r\n', '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
const ownLicense = readFileSync(join(root, 'LICENSE'), 'utf8');
assert.match(ownLicense, /^MIT License/);
assert.match(ownLicense, /Copyright \(c\) 2026 Tobias Glawe/);

const workspaceManifests = [
  '.',
  'apps/server',
  'apps/web',
  'apps/worker',
  'adapters/mcp',
  'packages/db',
  'packages/contracts',
  'packages/domain',
  'packages/i18n',
].map((relative) =>
  JSON.parse(readFileSync(join(root, relative, 'package.json'), 'utf8')),
);
const workspaceNames = new Set(
  workspaceManifests.map((manifest) => manifest.name),
);
for (const manifest of workspaceManifests) {
  assert.equal(manifest.license, 'MIT');
  for (const field of ['dependencies', 'devDependencies']) {
    for (const [name, version] of Object.entries(manifest[field] ?? {})) {
      if (version === 'workspace:*' && workspaceNames.has(name)) continue;
      assert.match(
        version,
        /^\d+\.\d+\.\d+(?:[-+].*)?$/,
        `${name} must be pinned`,
      );
    }
  }
}

assert.ok(
  process.env.npm_execpath,
  'Run via pnpm notices:generate or pnpm check:notices',
);
const result = spawnSync(
  process.execPath,
  [process.env.npm_execpath, 'licenses', 'list', '--prod', '--json'],
  {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  },
);
if (result.error) throw result.error;
assert.equal(result.status, 0, result.stderr);
const groups = JSON.parse(result.stdout);
const packages = new Map();
for (const entries of Object.values(groups)) {
  for (const entry of entries) {
    for (const path of entry.paths) {
      const manifest = JSON.parse(
        readFileSync(join(path, 'package.json'), 'utf8'),
      );
      const key = `${manifest.name}@${manifest.version}`;
      if (manifest.private && workspaceNames.has(manifest.name)) continue;
      const files = readdirSync(path)
        .filter((name) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(name))
        .sort();
      let fallback =
        key === 'abstract-logging@2.0.1'
          ? [
              {
                name: 'MIT licence (see licenses/README.md for provenance)',
                text: normalizeText(
                  readFileSync(
                    join(root, 'licenses/abstract-logging.txt'),
                    'utf8',
                  ),
                ),
              },
            ]
          : [];
      if (key === 'drizzle-orm@0.45.4') {
        fallback = [
          {
            name: 'Apache-2.0 licence from the exact upstream release (see licenses/README.md)',
            text: normalizeText(
              readFileSync(join(root, 'licenses/drizzle-orm.txt'), 'utf8'),
            ),
          },
        ];
      }
      if (key === '@epic-web/invariant@1.0.0') {
        fallback = [
          {
            name: 'Supplemental MIT licence (see licenses/README.md for provenance)',
            text: normalizeText(
              readFileSync(
                join(root, 'licenses/epic-web-invariant.txt'),
                'utf8',
              ),
            ),
          },
        ];
      }
      if (files.length === 0 && fallback.length === 0) {
        const readme = readdirSync(path).find((name) =>
          /^readme(?:\.md)?$/i.test(name),
        );
        if (readme) {
          const embedded = readFileSync(join(path, readme), 'utf8').match(
            /^#{1,6}\s+licen[cs]e[^\n]*\n([\s\S]*)/im,
          )?.[1];
          if (
            entry.license === 'MIT' &&
            embedded?.includes('Permission is hereby granted') &&
            embedded.includes('THE SOFTWARE IS PROVIDED')
          ) {
            fallback = [
              {
                name: `${readme} licence section`,
                text: normalizeText(embedded),
              },
            ];
          }
        }
      }
      assert.ok(
        files.length || fallback.length,
        `Missing upstream licence file: ${key}`,
      );
      assert.ok(
        entry.license && entry.license !== 'UNKNOWN',
        `Unknown licence: ${key}`,
      );
      packages.set(key, {
        license: entry.license,
        files: [
          ...files.map((name) => ({
            name,
            text: normalizeText(readFileSync(join(path, name), 'utf8')),
          })),
          ...fallback,
        ],
      });
    }
  }
}
assert.ok(
  packages.has('fastify@5.12.8'),
  'Expected production graph is missing',
);

let output = `# Third-party notices\n\nGenerated with \`pnpm notices:generate\` from the installed, locked production dependency graph. Do not edit by hand.\n\nP8.4 release scope: this notice set covers the installed, locked production dependency graph of every workspace package — the Fastify server, PostgreSQL database layer, authentication/session/CSRF/rate-limit/Helmet runtime, native Argon2 bindings, the bundled browser assets (React, Tailwind, dnd-kit, lucide-react, i18next), the opt-in outbox worker (Nodemailer) and the local stdio MCP adapter (@modelcontextprotocol/sdk). Own workspace packages use the repository MIT licence. The deployed server and worker production graphs were reconciled against this set; the notice set is a superset because it also covers the browser bundle and the adapter. Development-only tools and the Node.js/PostgreSQL base images retain their own bundled licences. No copied third-party source or assets were found beyond the repository's own apps/web/public/favicon.svg; external code enters only through these locked dependencies. This file is not an SBOM; the P8.4 dependency inventory, deployed-graph reconciliation and scan results are recorded in docs/evidence/p8.4.md.\n\n`;
for (const [key, pkg] of [...packages].sort(([a], [b]) =>
  a < b ? -1 : a > b ? 1 : 0,
)) {
  output += `## ${key}\n\nLicence: ${pkg.license}\n\n`;
  for (const file of pkg.files) {
    output += `### ${file.name}\n\n~~~~text\n${file.text}\n~~~~\n\n`;
  }
}
const destination = join(root, 'THIRD_PARTY_NOTICES.md');
output = output.trimEnd() + '\n';
if (process.argv.includes('--check')) {
  assert.equal(
    readFileSync(destination, 'utf8').replaceAll('\r\n', '\n'),
    output,
    'Notices differ from installed production dependencies; run pnpm notices:generate',
  );
  console.log(
    `MIT and exact dependency pins verified; ${packages.size} runtime notices match.`,
  );
} else {
  writeFileSync(destination, output);
  console.log(`Generated ${packages.size} runtime dependency notices.`);
}
