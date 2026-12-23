// Tripwire: database errors quote the values being saved, so a caught error may only be logged
// through `safeError`. Finds variables named like a caught error; another name escapes it.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const APP = join(__dirname, '..', '..', 'app');
const SAFE = new Set(['safeError', 'authFailure', 'pgError']);

function unsafeLogs(source: string): string[] {
  const found: string[] = [];
  const search = (node: ts.Node, call?: ts.CallExpression) => {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText();
      if (SAFE.has(name)) return;
      if (/^console\b/.test(name)) call = node;
    }
    if (call && ts.isIdentifier(node) && /^(e|ex|err|error)\d?$/.test(node.text)) {
      const isName = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
      if (!isName) found.push(call.getText());
    }
    ts.forEachChild(node, (child) => search(child, call));
  };
  search(ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return found;
}

describe('logging caught errors', () => {
  it('recognises an error that is logged as it is', () => {
    for (const code of [
      'console.error(err);',
      "console.warn('x', error);",
      'console.error(`x: ${err.message}`);',
      "console.error('x', String(e));",
    ]) {
      expect(unsafeLogs(code), code).toHaveLength(1);
    }
    expect(unsafeLogs("console.error('error', safeError(err), log.error);")).toEqual([]);
  });

  it('goes through safeError everywhere in the app', () => {
    const files = readdirSync(APP, { recursive: true, encoding: 'utf8' });
    const found = files
      .filter((file) => /\.(ts|tsx|mjs)$/.test(file))
      .flatMap((file) =>
        unsafeLogs(readFileSync(join(APP, file), 'utf8')).map((call) => `${file}: ${call}`),
      );
    expect(found).toEqual([]);
  });
});
