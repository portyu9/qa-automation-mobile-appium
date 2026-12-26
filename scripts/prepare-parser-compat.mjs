/** Restore only the removed domhandler predicate re-exports on patched domutils 4.
 * The registry lock remains authoritative. No vulnerable algorithm, suppression,
 * lifecycle script, registry replacement, or fabricated package version is used.
 */
import { readFile, writeFile, lstat, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PREDICATES = ['isTag', 'isCDATA', 'isText', 'isComment', 'isDocument', 'hasChildren'];
const RESTORE = `export { ${PREDICATES.join(', ')} } from "domhandler";\n`;
const MODULES = ['feeds', 'helpers', 'legacy', 'manipulation', 'querying', 'stringify', 'traversal'];

function requireValue(condition, message) {
  if (!condition) throw new Error(`Parser compatibility preparation refused: ${message}`);
}

export function compatibleVersion(version) {
  const match = /^4\.(\d+)\.(\d+)$/u.exec(String(version));
  return Boolean(match && (Number(match[1]) > 1 || (Number(match[1]) === 1 && Number(match[2]) >= 2)));
}

export function restoredEntry(source, extension) {
  requireValue(['js', 'd.ts'].includes(extension), 'unreviewed entrypoint extension');
  requireValue(typeof source === 'string' && source.length < 4096, 'entrypoint is not bounded text');
  const original = source.endsWith(RESTORE) ? source.slice(0, -RESTORE.length) : source;
  const lines = original.trimEnd().split('\n');
  requireValue(lines.pop() === `//# sourceMappingURL=index.${extension}.map`, 'unexpected entrypoint trailer');
  const exports = lines.map((line) => /^export \* from "\.\/([a-z]+)\.js";$/u.exec(line)?.[1]);
  requireValue(exports.length === MODULES.length && [...exports].sort().join(',') === MODULES.join(','),
    'entrypoint changed beyond the reviewed upstream export-only surface');
  return `${original.endsWith('\n') ? original : `${original}\n`}${RESTORE}`;
}

export async function prepare(root = process.cwd()) {
  root = await realpath(root);
  const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(resolve(root, 'package-lock.json'), 'utf8'));
  const version = manifest.overrides?.domutils;
  requireValue(compatibleVersion(version), 'domutils override must select patched stable 4.x (at least 4.1.2)');
  requireValue(lock.lockfileVersion === 3 && lock.packages && typeof lock.packages === 'object', 'missing version-3 lock');
  const entries = Object.entries(lock.packages).filter(([path, entry]) =>
    path.endsWith('/domutils') || entry?.name === 'domutils');
  requireValue(entries.length > 0, 'no locked domutils implementation');
  const updates = [];
  for (const [relative, entry] of entries) {
    requireValue(/^(?:node_modules\/(?:@[^/]+\/)?[^/]+\/)*node_modules\/domutils$/u.test(relative), 'unreviewed DOM package path');
    requireValue(entry.version === version && entry.link !== true &&
      entry.resolved === `https://registry.npmjs.org/domutils/-/domutils-${version}.tgz` &&
      /^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(String(entry.integrity)), 'DOM lock identity or registry integrity changed');
    const directory = resolve(root, relative);
    requireValue(await realpath(directory) === directory, 'DOM package is aliased or outside the checkout');
    const installed = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'));
    requireValue(installed.name === 'domutils' && installed.version === version && installed.type === 'module' &&
      installed.main === './dist/index.js' && installed.types === './dist/index.d.ts' &&
      installed.exports?.['.']?.default === './dist/index.js' &&
      installed.exports?.['.']?.types === './dist/index.d.ts', 'installed DOM identity or entrypoint changed');
    for (const extension of ['js', 'd.ts']) {
      const file = resolve(directory, `dist/index.${extension}`);
      requireValue(file.startsWith(`${root}${sep}`) && await realpath(file) === file &&
        (await lstat(file)).isFile(), 'entrypoint is not a real checkout-local regular file');
      const source = await readFile(file, 'utf8');
      const restored = restoredEntry(source, extension);
      if (source !== restored) updates.push([file, restored]);
    }
  }
  // Validate the entire installed graph before writing anything. Repeated calls
  // are idempotent; an interrupted preparation cannot authorize a passing test.
  for (const [file, source] of updates) await writeFile(file, source, 'utf8');
  return { packages: entries.length, updatedFiles: updates.length, version };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await prepare();
  console.log(`Parser compatibility prepared: domutils ${result.version}, ${result.packages} registry package(s), ${result.updatedFiles} export-only file update(s).`);
}
