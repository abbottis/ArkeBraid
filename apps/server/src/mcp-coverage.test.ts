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
});
