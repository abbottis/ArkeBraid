import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { JSON_API_ROUTE_POLICIES } from './authorization/policies.js';

const matrixDocument = readFileSync(
  fileURLToPath(new URL('../../../docs/MCP_ADAPTER.md', import.meta.url)),
  'utf8',
);
const matrixStart = matrixDocument.indexOf('### HTTP route-to-tool matrix');
if (matrixStart < 0)
  throw new Error('Missing MCP route-to-tool matrix section.');

type MatrixRow = { operation: string; disposition: string };

function matrixRows(): MatrixRow[] {
  return matrixDocument
    .slice(matrixStart)
    .split('\n')
    .flatMap((line) => {
      const match =
        /^\| `(GET|POST|PATCH|DELETE|PUT) (\/api\/v1\/[^`]+)`[^|]*\|\s+(.*?)\s+\|$/.exec(
          line,
        );
      return match
        ? [{ operation: `${match[1]} ${match[2]}`, disposition: match[3]! }]
        : [];
    });
}

const profilesSource = readFileSync(
  fileURLToPath(
    new URL('../../../adapters/mcp/src/profiles.ts', import.meta.url),
  ),
  'utf8',
);

function profileToolNames(constName: string): string[] {
  const startMarker = `export const ${constName} = [`;
  const start = profilesSource.indexOf(startMarker);
  if (start < 0) throw new Error(`Missing ${constName} in profiles.ts.`);
  const end = profilesSource.indexOf('] as const;', start);
  if (end < 0) throw new Error(`Missing end of ${constName} in profiles.ts.`);
  const body = profilesSource.slice(start + startMarker.length, end);
  return [...body.matchAll(/'([a-z][a-z0-9_]*)'/g)].map((match) => match[1]!);
}

describe('MCP adapter capability matrix', () => {
  it('maps every released JSON API operation to a tool or documented exclusion', () => {
    const rows = matrixRows();
    expect(rows.length).toBeGreaterThanOrEqual(
      Object.keys(JSON_API_ROUTE_POLICIES).length,
    );
    const mapped = new Set(rows.map((row) => row.operation));
    const missing = Object.keys(JSON_API_ROUTE_POLICIES).filter(
      (operation) => !mapped.has(operation),
    );
    expect(missing).toEqual([]);
  });

  it('gives each matrix row an explicit tool name or exclusion reason', () => {
    for (const row of matrixRows()) {
      expect(/`[a-z][a-z0-9_]*`|^Excluded: /.test(row.disposition)).toBe(true);
    }
  });

  it('documents MCP tool profiles and keeps the matrix aligned with profiles.ts', () => {
    for (const token of ['ARKEBRAID_MCP_PROFILE', 'core', 'planning', 'full']) {
      expect(matrixDocument).toContain(token);
    }

    const core = profileToolNames('CORE_MCP_TOOLS');
    const planningOnly = profileToolNames('PLANNING_ONLY_MCP_TOOLS');
    const fullOnly = profileToolNames('FULL_ONLY_MCP_TOOLS');
    expect(core).toHaveLength(19);
    expect(planningOnly).toHaveLength(34);
    expect(fullOnly).toHaveLength(6);
    expect(new Set([...core, ...planningOnly]).size).toBe(53);
    expect(new Set([...core, ...planningOnly, ...fullOnly]).size).toBe(59);

    const knownTools = new Set([...core, ...planningOnly, ...fullOnly]);
    const matrixTools = matrixRows().flatMap((row) => {
      // Tool names lead the disposition; parenthesised text carries parameter
      // qualifiers such as `action` or `status`, which are not tool names.
      const toolPart = row.disposition.split('(')[0] ?? '';
      return [...toolPart.matchAll(/`([a-z][a-z0-9_]*)`/g)].map(
        (match) => match[1]!,
      );
    });
    expect(matrixTools.filter((tool) => !knownTools.has(tool))).toEqual([]);
  });
});
