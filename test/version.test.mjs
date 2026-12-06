import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// background.js reloads itself when its own version differs from the manifest's (stale cached code),
// so the two must always be bumped together.
test("background.js CODE_VERSION matches manifest.json's version", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const code = fs.readFileSync(new URL('../src/background.js', import.meta.url), 'utf8').match(/CODE_VERSION = '([^']+)'/)?.[1];
  assert.equal(code, manifest.version);
});
