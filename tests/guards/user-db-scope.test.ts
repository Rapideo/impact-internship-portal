// Tripwire for the employer write boundary. The app's `db` login bypasses row-level security,
// so an employer write made on it, or a `db` query inside a `withUserDb` callback, is
// unrestricted while looking protected. A helper that uses `db` internally is not detected.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const APP = join(__dirname, '..', '..', 'app');
const files = readdirSync(APP, { recursive: true, encoding: 'utf8' }).filter((f) =>
  /\.tsx?$/.test(f),
);
const UNRESTRICTED = new Set(['db', 'dbService']);

function visit(node: ts.Node, on: (node: ts.Node) => void) {
  on(node);
  ts.forEachChild(node, (child) => visit(child, on));
}
const parse = (name: string, source: string) =>
  ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** Uses of an unrestricted client inside a `withUserDb` callback. */
function leaks(name: string, source: string): string[] {
  const found: string[] = [];
  visit(parse(name, source), (node) => {
    if (!ts.isCallExpression(node) || node.expression.getText() !== 'withUserDb') return;
    for (const argument of node.arguments) {
      visit(argument, (inner) => {
        if (ts.isIdentifier(inner) && UNRESTRICTED.has(inner.text)) {
          found.push(`${name}: ${inner.parent.getText()}`);
        }
      });
    }
  });
  return found;
}

/** Writes made directly on an unrestricted client. */
function directWrites(name: string, source: string): string[] {
  const found: string[] = [];
  visit(parse(name, source), (node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      UNRESTRICTED.has(node.expression.text) &&
      ['insert', 'update', 'delete', 'execute', 'transaction'].includes(node.name.text)
    ) {
      found.push(`${name}: ${node.getText()}`);
    }
  });
  return found;
}

const read = (file: string) => readFileSync(join(APP, file), 'utf8');

describe('employer writes stay under row-level security', () => {
  it('detects both mistakes', () => {
    expect(leaks('x.tsx', 'withUserDb(auth, (tx) => db.select())')).toHaveLength(1);
    expect(leaks('x.tsx', 'withUserDb(auth, (tx) => tx.select()); db.select();')).toEqual([]);
    expect(directWrites('x.tsx', 'db.update(roles)')).toHaveLength(1);
    expect(directWrites('x.tsx', 'tx.update(roles); db.select()')).toEqual([]);
  });

  it('no withUserDb callback uses an unrestricted client', () => {
    expect(files.flatMap((file) => leaks(file, read(file)))).toEqual([]);
  });

  it('no employer route writes on an unrestricted client', () => {
    const routes = files.filter((file) => /routes[\\/]employer\./.test(file));
    expect(routes.length).toBeGreaterThan(10);
    expect(routes.flatMap((file) => directWrites(file, read(file)))).toEqual([]);
  });
});
