import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('chat sidebar exposes pin, rename and delete behind a kebab menu', async () => {
  const chat = await readFile(path.join(root, 'src/screens-chat.jsx'), 'utf8');
  const screen = chat.slice(chat.indexOf('function ChatScreen('), chat.indexOf('function ChatThread('));

  assert.match(screen, /<Dropdown align="right" width="w-44" trigger=/);
  assert.match(screen, /<Icon name="dots"/);
  assert.match(screen, /aria-label=\{t\('chat\.actions'\)\}/);
  assert.match(screen, /<MenuItem icon="thumbtack" onClick=\{\(\) => togglePin\(s\)\}>\{s\.pinned_at \? t\('chat\.unpin'\) : t\('chat\.pin'\)\}<\/MenuItem>/);
  assert.match(screen, /<MenuItem icon="edit" onClick=\{\(\) => openRename\(s\)\}>\{t\('chat\.rename'\)\}<\/MenuItem>/);
  assert.match(screen, /<MenuItem icon="trash" danger onClick=\{\(\) => setConfirmDel\(s\)\}>\{t\('action\.delete'\)\}<\/MenuItem>/);

  // Order matches Pin -> Rename -> Delete.
  const pinIdx = screen.indexOf('togglePin(s)');
  const renameIdx = screen.indexOf('openRename(s)');
  const delIdx = screen.indexOf('setConfirmDel(s)');
  assert.ok(pinIdx > 0 && renameIdx > pinIdx && delIdx > renameIdx);

  // Pinned sessions display a thumbtack indicator, and rename opens a modal.
  assert.match(screen, /\{s\.pinned_at && <span[^>]*><Icon name="thumbtack"/);
  assert.match(screen, /<Modal open=\{!!renaming\}/);
  assert.match(screen, /api\.updateSession\(renaming\.id, \{ title \}\)/);
  assert.match(screen, /api\.updateSession\(sess\.id, \{ pinned: !sess\.pinned_at \}\)/);

  const api = await readFile(path.join(root, 'src/mockapi.jsx'), 'utf8');
  assert.match(api, /updateSession\(id, body\) \{ return PATCH\('\/api\/chat\/sessions\/' \+ id, body\); \}/);

  const icons = await readFile(path.join(root, 'src/icons.jsx'), 'utf8');
  assert.match(icons, /pin: 'M12 21s-7-6\.3-7-11/, 'existing map-pin icon stays intact');
  assert.match(icons, /thumbtack: 'M12 17v5M9 10\.76/);
});

test('renaming a chat counts characters like the server and says when there are too many', async () => {
  const chat = await readFile(path.join(root, 'src/screens-chat.jsx'), 'utf8');
  const start = chat.indexOf('const CHAT_TITLE_MAX');
  const end = chat.indexOf('function ChatScreen(');
  assert.ok(start > 0 && end > start, 'could not locate the chat title helpers');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`${chat.slice(start, end)}; globalThis.max = CHAT_TITLE_MAX;`, sandbox, { filename: 'chat-title.js' });
  const { chatTitleLength, max } = sandbox;

  const api = await readFile(path.resolve(root, '../internal/api/api.go'), 'utf8');
  assert.equal(max, Number(/const maxChatTitleLength = (\d+)/.exec(api)[1]), 'console and server share the limit');
  assert.equal(chatTitleLength(undefined), 0);
  assert.equal(chatTitleLength('   '), 0);
  assert.equal(chatTitleLength('  Reunião  '), 7);
  assert.equal(chatTitleLength('📌'.repeat(max)), max);
  assert.equal(chatTitleLength('📌'.repeat(max + 1)), max + 1);

  // Nothing is cut while typing: a long title is flagged and cannot be saved.
  const screen = chat.slice(end, chat.indexOf('function ChatThread('));
  assert.doesNotMatch(screen, /maxLength/);
  assert.match(screen, /const renameTooLong = renameLength > CHAT_TITLE_MAX;/);
  assert.match(screen, /if \(!title \|\| renameTooLong\) return;/);
  assert.match(screen, /aria-invalid=\{renameTooLong\}/);
  assert.match(screen, /\{renameLength\}\/\{CHAT_TITLE_MAX\}/);
  assert.match(screen, /disabled=\{!renameLength \|\| renameTooLong \|\| renameBusy\}/);
});
