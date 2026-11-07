import test from 'node:test';
import assert from 'node:assert/strict';
import { versionLabel } from './version.mjs';
test('only the current client plugin version is displayed', () => {
  assert.equal(versionLabel({knowledge:'0.3.7',client:'PI-Desktop',adapter:'0.1.1'}), 'v0.3.7');
  assert.equal(versionLabel({knowledge:'0.3.7',client:'DSH',adapter:'0.1.1'}), 'v0.1.1');
  assert.equal(versionLabel({client:'DSH',adapter:'0.1.1-rc.2'}), 'v0.1.1-rc.2');
  assert.equal(versionLabel({knowledge:'0.3.7',client:'DSH'}), '');
  assert.equal(versionLabel({knowledge:'0.3.7',client:'DSH',adapter:'<script>unsafe</script>'}), '');
  assert.equal(versionLabel(undefined), '');
  assert.equal(versionLabel({knowledge:'<script>unsafe</script>'}), '');
});
