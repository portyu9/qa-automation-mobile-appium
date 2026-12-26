import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compatibleVersion, prepare, restoredEntry, PREDICATES } from './prepare-parser-compat.mjs';

const require = createRequire(import.meta.url);
const webdriver = createRequire(require.resolve('webdriverio'));
const cheerio = webdriver('cheerio');
const fromCheerio = createRequire(webdriver.resolve('cheerio'));
const domutils = fromCheerio('domutils');
const fromDomutils = createRequire(fromCheerio.resolve('domutils'));
const handler = fromDomutils('domhandler');
const parser = fromCheerio('htmlparser2');
const modules = ['feeds', 'helpers', 'legacy', 'manipulation', 'querying', 'stringify', 'traversal'];
const original = (extension) => modules.map((name) => `export * from "./${name}.js";\n`).join('') +
  `//# sourceMappingURL=index.${extension}.map\n`;

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'parser-compat-'));
  const directory = join(root, 'node_modules/domutils');
  await mkdir(join(directory, 'dist'), { recursive: true });
  const manifest = { overrides: { domutils: '4.1.2' } };
  const lock = { lockfileVersion: 3, packages: { 'node_modules/domutils': {
    version: '4.1.2', resolved: 'https://registry.npmjs.org/domutils/-/domutils-4.1.2.tgz',
    integrity: 'sha512-AAAA',
  } } };
  const installed = {
    name: 'domutils', version: '4.1.2', type: 'module', main: './dist/index.js', types: './dist/index.d.ts',
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
  };
  const save = async () => {
    await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
    await writeFile(join(root, 'package-lock.json'), JSON.stringify(lock));
    await writeFile(join(directory, 'package.json'), JSON.stringify(installed));
  };
  await save();
  for (const extension of ['js', 'd.ts']) await writeFile(join(directory, `dist/index.${extension}`), original(extension));
  try { await run({ root, directory, manifest, lock, installed, save }); }
  finally { await rm(root, { recursive: true }); }
}

test('preparation is additive and idempotent, never rewriting DOM algorithms', async () => {
  await fixture(async ({ root, directory }) => {
    const algorithm = join(directory, 'dist/querying.js');
    await writeFile(algorithm, 'unchanged upstream algorithm fixture');
    assert.deepEqual(await prepare(root), { packages: 1, updatedFiles: 2, version: '4.1.2' });
    assert.deepEqual(await prepare(root), { packages: 1, updatedFiles: 0, version: '4.1.2' });
    assert.equal(await readFile(algorithm, 'utf8'), 'unchanged upstream algorithm fixture');
  });
});

test('unpatched, prerelease, ambiguous, and unreviewed major versions are refused', () => {
  for (const value of ['3.2.2', '4.0.9', '4.1.1', '4.1.2-beta.1', '5.0.0', '^4.1.2', '', null]) {
    assert.equal(compatibleVersion(value), false, String(value));
  }
  assert.equal(compatibleVersion('4.1.2'), true);
  assert.equal(compatibleVersion('4.2.0'), true);
});

test('unexpected code, duplicate exports, and altered source maps fail closed', () => {
  const source = original('js');
  for (const value of [source + 'globalThis.compromised = true;\n',
    source.replace('"./feeds.js"', '"../feeds.js"'), source.replace('"./feeds.js"', '"./helpers.js"'),
    source.replace('index.js.map', 'other.map'), 'x'.repeat(5000)]) {
    assert.throws(() => restoredEntry(value, 'js'), /preparation refused/);
  }
  assert.throws(() => restoredEntry(source, 'cjs'), /extension/);
});

test('malformed lock, foreign registry, and installed identity changes cannot authorize writes', async () => {
  const mutations = [
    ({ lock }) => { lock.lockfileVersion = 2; },
    ({ lock }) => { lock.packages = {}; },
    ({ lock }) => { lock.packages['node_modules/domutils'].version = '3.2.2'; },
    ({ lock }) => { lock.packages['node_modules/domutils'].link = true; },
    ({ lock }) => { lock.packages['node_modules/domutils'].resolved = 'https://evil.invalid/domutils.tgz'; },
    ({ lock }) => { lock.packages['node_modules/domutils'].integrity = ''; },
    ({ installed }) => { installed.version = '3.2.2'; },
    ({ installed }) => { installed.exports['.'].default = './dist/other.js'; },
  ];
  for (const mutate of mutations) await fixture(async (value) => {
    mutate(value); await value.save();
    await assert.rejects(prepare(value.root), /preparation refused/);
    assert.equal(await readFile(join(value.directory, 'dist/index.js'), 'utf8'), original('js'));
  });
});

test('all entrypoints are checked before mutation and symlink substitution is rejected', async () => {
  await fixture(async ({ root, directory }) => {
    await writeFile(join(directory, 'dist/index.d.ts'), 'unexpected declaration');
    await assert.rejects(prepare(root), /preparation refused/);
    assert.equal(await readFile(join(directory, 'dist/index.js'), 'utf8'), original('js'));
  });
  await fixture(async ({ root, directory }) => {
    const target = join(root, 'outside.js');
    await writeFile(target, original('js'));
    await rm(join(directory, 'dist/index.js'));
    await symlink(target, join(directory, 'dist/index.js'));
    await assert.rejects(prepare(root), /preparation refused/);
    assert.equal(await readFile(target, 'utf8'), original('js'));
  });
});

test('actual predicate exports delegate to the installed domhandler implementation', () => {
  for (const name of PREDICATES) assert.equal(domutils[name], handler[name], name);
});

test('actual Cheerio parses incorrect low-surrogate pairs without crashing', () => {
  assert.doesNotThrow(() => cheerio.load('<p>\udc00\udc00</p>').html());
});

test('actual Cheerio preserves traversal, cloning, removal, positional selectors, and serialization', () => {
  const $ = cheerio.load('<main><div class="a"><p>alpha</p><p>beta</p></div></main>');
  assert.equal($('main').find('div.a > p:first-child').text(), 'alpha');
  const copy = $('div').clone();
  copy.find('p').last().text('gamma');
  $('main').append(copy);
  assert.deepEqual($('p').map((_, n) => $(n).text()).get(), ['alpha', 'beta', 'alpha', 'gamma']);
  $('div').first().remove();
  assert.equal($('main').children().length, 1);
  assert.equal(cheerio.load($.html())('p').length, 2);
  const xml = cheerio.load('<root><item id="a"/><item id="b"/></root>', { xmlMode: true });
  assert.equal(xml('item:eq(1)').attr('id'), 'b');
  assert.equal(xml('root').children().first().attr('id'), 'a');
  assert.match(xml.xml(), /id="b"/);
});

test('nested feed items do not multiply media results', () => {
  const xml = '<rss><channel><item><title>A</title><item><media:content url="x"/></item></item></channel></rss>';
  const feed = domutils.getFeed(parser.parseDocument(xml, { xmlMode: true }).children);
  assert.equal(feed.items.length, 1);
  assert.equal(feed.items.reduce((count, item) => count + item.media.length, 0), 1);
});

test('find and findAll retain linear child access on deeply nested documents', () => {
  let childReads = 0;
  let node = new handler.Element('leaf', {}, []);
  const depth = 12000;
  for (let i = 0; i < depth; i++) {
    const children = [node];
    const parent = new handler.Element('n', {}, []);
    node.parent = parent;
    Object.defineProperty(parent, 'children', { get() { childReads++; return children; } });
    node = parent;
  }
  assert.equal(domutils.findAll(() => true, [node]).length, depth + 1);
  assert.ok(childReads <= depth * 4, `findAll child reads: ${childReads}`);
  childReads = 0;
  assert.equal(domutils.find(() => true, [node], true, Infinity).length, depth + 1);
  assert.ok(childReads <= depth * 4, `find child reads: ${childReads}`);
});
