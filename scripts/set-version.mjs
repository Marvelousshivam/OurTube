#!/usr/bin/env node
// Sets the app version everywhere it lives, so a release tag, the installer
// and the updater all agree:  npm run release:version 1.1.0
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) {
  console.error('Usage: npm run release:version <major.minor.patch>, e.g. 1.1.0');
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const setJsonVersion = (rel) => {
  const file = join(root, rel);
  const json = JSON.parse(readFileSync(file, 'utf8'));
  json.version = version;
  writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
  console.log(`${rel} -> ${version}`);
};

setJsonVersion('src-tauri/tauri.conf.json');

const cargoPath = join(root, 'src-tauri/Cargo.toml');
const cargo = readFileSync(cargoPath, 'utf8');
// Only the [package] version, which is the first `version = "..."` line.
const updated = cargo.replace(/^version = "[^"]*"/m, `version = "${version}"`);
writeFileSync(cargoPath, updated);
console.log(`src-tauri/Cargo.toml -> ${version}`);

// The lock file names the app's own version too.
const lockPath = join(root, 'src-tauri/Cargo.lock');
const lock = readFileSync(lockPath, 'utf8');
writeFileSync(lockPath, lock.replace(/(name = "ourtube"\r?\nversion = ")[^"]*"/, `$1${version}"`));
console.log(`src-tauri/Cargo.lock -> ${version}`);

console.log(`\nNext: commit, then  git tag v${version} && git push origin v${version}`);
