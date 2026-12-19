import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const webdriverRequire = createRequire(require.resolve('webdriverio'));
const { resolve: resolveImport } = await import('import-meta-resolve');
const configRequire = createRequire(resolveImport('@wdio/config', import.meta.resolve('webdriverio')));
const archiverPath = webdriverRequire.resolve('archiver');
const archiverRequire = createRequire(archiverPath);
const readdirPath = archiverRequire.resolve('readdir-glob');
const readdirRequire = createRequire(readdirPath);
const cheerioRequire = createRequire(webdriverRequire.resolve('cheerio'));
const selectRequire = createRequire(cheerioRequire.resolve('cheerio-select'));
const cssSelectRequire = createRequire(selectRequire.resolve('css-select'));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'appium-security-{literal}-'));
  mkdirSync(join(root, 'nested'));
  mkdirSync(join(root, 'secret'));
  for (const [name, value] of [['alpha.txt', 'alpha'], ['nested/beta.txt', 'beta'], ['secret/token.txt', 'private'], ['ignore.js', 'ignored']]) {
    writeFileSync(join(root, name), value);
  }
  return root;
}

function version(from, name) {
  return JSON.parse(readFileSync(from.resolve(name + '/package.json'), 'utf8')).version;
}

test('actual dependency consumers resolve only the qualified override versions', () => {
  assert.equal(version(selectRequire, 'css-what'), manifest.overrides['css-what']);
  assert.equal(version(cssSelectRequire, 'css-what'), manifest.overrides['css-what']);
  assert.equal(version(configRequire, 'glob'), manifest.overrides.glob);
  assert.equal(version(readdirRequire, 'minimatch'), manifest.overrides.minimatch);
  const globRequire = createRequire(configRequire.resolve('glob'));
  assert.equal(version(globRequire, 'minimatch'), manifest.overrides.minimatch);
});

test('CommonJS selector consumers load the patched ESM parser and preserve selection', () => {
  const cheerio = webdriverRequire('cheerio');
  const $ = cheerio.load('<main><ul><li class="item" data-code="a:b"><span>Alpha</span></li><li class="item" hidden>Beta</li><li class="item">Gamma</li></ul></main>');
  assert.equal($('li.item:not([hidden]):has(span)').text(), 'Alpha');
  assert.equal($('li[data-code="a:b"]').text(), 'Alpha');
  assert.equal($('li:nth-child(2)').text(), 'Beta');
  assert.equal($('li:is(:first-child,:last-child)').length, 2);
  for (const from of [selectRequire, cssSelectRequire]) {
    const parser = from('css-what');
    assert.equal(typeof parser.parse, 'function');
    assert.equal(typeof parser.stringify, 'function');
    const selector = 'main > ul > li.item:not([hidden])';
    assert.deepEqual(parser.parse(parser.stringify(parser.parse(selector))), parser.parse(selector));
  }
});

test('patched CSS parser rejects structural delimiters and handles bounded nesting', () => {
  const parser = selectRequire('css-what');
  assert.throws(() => parser.parse('x{color:red}'));
  const nested = ':is('.repeat(128) + '.item' + ')'.repeat(128);
  const parsed = parser.parse(nested);
  assert.deepEqual(parser.parse(parser.stringify(parsed)), parsed);
});

test('archive readdir consumer preserves matching and excluded directories', async () => {
  const root = fixture();
  try {
    const readdirGlob = archiverRequire('readdir-glob');
    const matches = await new Promise((resolve, reject) => {
      const found = [];
      const walker = readdirGlob(root, { pattern: '**/*.txt', ignore: 'secret/**', nodir: true });
      walker.on('match', (entry) => found.push(entry.relative));
      walker.on('error', reject);
      walker.on('end', () => resolve(found.sort()));
    });
    assert.deepEqual(matches, ['alpha.txt', 'nested/beta.txt']);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('actual Archiver ZIP glob pipeline preserves entries and excludes private paths', async () => {
  const root = fixture();
  try {
    const { ZipArchive } = await import(pathToFileURL(archiverPath).href);
    const archive = new ZipArchive({ zlib: { level: 0 } });
    const names = [];
    const chunks = [];
    const ended = new Promise((resolve, reject) => {
      archive.on('data', (chunk) => chunks.push(chunk));
      archive.on('entry', (entry) => names.push(entry.name));
      archive.on('error', reject);
      archive.on('end', resolve);
    });
    archive.glob('**/*.txt', { cwd: root, ignore: 'secret/**' });
    await Promise.all([archive.finalize(), ended]);
    assert.deepEqual(names.sort(), ['alpha.txt', 'nested/beta.txt']);
    assert.deepEqual([...Buffer.concat(chunks).subarray(0, 4)], [80, 75, 3, 4]);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('WebdriverIO config glob handles absolute exclusions beneath literal brace paths', () => {
  const root = fixture();
  try {
    const { globSync } = configRequire('glob');
    const found = globSync('**/*.txt', { cwd: root, ignore: join(root, 'secret/**'), nodir: true });
    assert.deepEqual(found.sort(), ['alpha.txt', 'nested/beta.txt']);
    const matcher = readdirRequire('minimatch');
    for (const literal of ['a[b].txt', '{alpha,beta}.txt', 'a?b.txt']) {
      const pattern = matcher.escape(literal, { magicalBraces: true });
      assert.equal(matcher.minimatch(literal, pattern), true, literal + ' -> ' + pattern);
      assert.equal(matcher.minimatch('unrelated.txt', pattern), false);
    }
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('WebdriverIO public API imports without opening a device connection', async () => {
  const webdriverio = await import('webdriverio');
  assert.equal(typeof webdriverio.remote, 'function');
  assert.equal(typeof webdriverio.multiRemote, 'function');
});
