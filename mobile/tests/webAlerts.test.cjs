const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../node_modules/typescript');

function load(file, modules = {}) {
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText,
    { exports, require: name => { if (!(name in modules)) throw Error(name); return modules[name]; } });
  return exports;
}

test('a web confirmation invokes only the explicitly chosen action, once', () => {
  const s = load('lib/webAlerts.ts');
  let deleted = 0;
  s.webAlert.alert('Delete template', 'Remove this template?', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => deleted++ },
  ]);
  const first = s.currentWebAlert();
  assert.equal(deleted, 0);
  s.respondToWebAlert(first.id, 1);
  s.respondToWebAlert(first.id, 1);
  assert.equal(deleted, 1);
  assert.equal(s.currentWebAlert(), null);
});

test('Escape cancels a destructive request without invoking its confirm callback', () => {
  const s = load('lib/webAlerts.ts');
  let deleted = 0, cancelled = 0;
  s.webAlert.alert('Delete', undefined, [
    { text: 'Cancel', style: 'cancel', onPress: () => cancelled++ },
    { text: 'Delete', style: 'destructive', onPress: () => deleted++ },
  ]);
  s.dismissWebAlert(s.currentWebAlert().id);
  assert.equal(cancelled, 1);
  assert.equal(deleted, 0);
  assert.equal(s.currentWebAlert(), null);
});

test('dismissal cannot accept a lone destructive action and respects noncancelable alerts', () => {
  const s = load('lib/webAlerts.ts');
  let deleted = 0, dismissed = 0;
  const buttons = [{ text: 'Delete', style: 'destructive', onPress: () => deleted++ }];
  s.webAlert.alert('Delete', undefined, buttons, { onDismiss: () => dismissed++ });
  s.dismissWebAlert(s.currentWebAlert().id);
  assert.equal(deleted, 0);
  assert.equal(dismissed, 1);
  s.webAlert.alert('Wait', undefined, buttons, { cancelable: false });
  const active = s.currentWebAlert();
  s.dismissWebAlert(active.id);
  assert.equal(s.currentWebAlert(), active);
});

test('nested success feedback and queued requests are not lost after confirmation', () => {
  const s = load('lib/webAlerts.ts');
  s.webAlert.alert('Archive?', undefined, [{ text: 'Archive', onPress: () => s.webAlert.alert('Archived') }]);
  s.webAlert.alert('Another message');
  s.respondToWebAlert(s.currentWebAlert().id, 0);
  assert.equal(s.currentWebAlert().title, 'Another message');
  s.respondToWebAlert(s.currentWebAlert().id, 0);
  assert.equal(s.currentWebAlert().title, 'Archived');
  s.respondToWebAlert(s.currentWebAlert().id, 0);
  assert.equal(s.currentWebAlert(), null);
});

test('stale clicks cannot confirm the next queued request', () => {
  const s = load('lib/webAlerts.ts');
  let second = 0;
  s.webAlert.alert('First');
  const oldId = s.currentWebAlert().id;
  s.webAlert.alert('Second', undefined, [{ text: 'Confirm', onPress: () => second++ }]);
  s.respondToWebAlert(oldId, 0);
  s.respondToWebAlert(oldId, 0);
  assert.equal(second, 0);
  assert.equal(s.currentWebAlert().title, 'Second');
});

test('an unsubscribed host receives no more updates', () => {
  const s = load('lib/webAlerts.ts');
  let updates = 0;
  const unsubscribe = s.subscribeWebAlerts(() => updates++);
  s.webAlert.alert('Saved');
  assert.equal(updates, 1);
  unsubscribe();
  s.respondToWebAlert(s.currentWebAlert().id, 0);
  assert.equal(updates, 1);
});

test('native alert entry forwards to the existing React Native implementation', () => {
  const native = { alert() {} };
  const s = load('lib/alert.ts', { 'react-native': { Alert: native } });
  assert.equal(s.Alert, native);
});
