import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const dir = await mkdtemp(join(tmpdir(), 'smart-router-package-'));
const run = (program, args, cwd) =>
  execFileSync(program, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, npm_config_cache: process.env.npm_config_cache ?? join(dir, 'npm-cache') },
  });
const root = resolve('.');
try {
  const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', dir], root))[0];
  const head = run('git', ['rev-parse', 'HEAD'], root).trim();
  for (const [label, source] of [
    ['tarball', join(dir, packed.filename)],
    ['git', 'git+' + pathToFileURL(root).href + '#' + head],
  ]) {
    const cwd = join(dir, label);
    await mkdir(cwd);
    await writeFile(
      join(cwd, 'package.json'),
      JSON.stringify({ name: 'installation-check', private: true, type: 'module' }),
    );
    run('npm', ['install', '--no-audit', '--no-fund', source], cwd);
    const manifest = JSON.parse(
      await readFile(join(cwd, 'node_modules/@lostinspacexoxo/smart-order-router/package.json'), 'utf8'),
    );
    assert.equal(manifest.version, '0.1.0');
    const output = run(join(cwd, 'node_modules/.bin/smart-order-router'), ['--help'], cwd);
    assert.match(output, /smart-order-router 0\.1\.0/);
    run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import * as lib from '@lostinspacexoxo/smart-order-router';
      for(const key of ['planSmartRoute','fetchOrderBook','fetchInstrumentRules','fetchSnapshots','createAdapters','RouteJournal','executeRoute','cancelRoute']) assert.equal(typeof lib[key],'function',key);
      assert.equal(lib.exchanges.length,10);
    `,
      ],
      cwd,
    );
    console.log(label + ' install: CLI and ESM exports passed');
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
