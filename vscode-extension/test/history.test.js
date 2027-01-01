const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {EventEmitter} = require('node:events');

// Run the provider with fake Python processes; the round-trip reports a Copilot URL and succeeds.
function provider(stored = []) {
  const source = fs.readFileSync(path.join(__dirname, '../extension.js'), 'utf8');
  const spawned = [];
  const cp = {spawn(_exe, args) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.stdin = {writable: true, write() {}};
    if (args[0] === '-c' || args[0] === '-m') { setImmediate(() => child.emit('close', 0, null)); return child; }
    spawned.push(args);
    setImmediate(() => {
      child.stderr.emit('data', Buffer.from('ROUNDTRIP_CHAT:{"url":"https://m365.cloud.microsoft/chat/conversation/abc"}\n'));
      child.stdout.emit('data', Buffer.from(JSON.stringify({chat_response: 'Done', diff_stat: '', status: '', chat_url: 'https://m365.cloud.microsoft/chat/conversation/abc'})));
      child.emit('close', 0, null);
    });
    return child;
  }};
  const vscodeStub = {window: {activeTextEditor: undefined, showInformationMessage() {}},
    workspace: {workspaceFolders: [{uri: {scheme: 'file', fsPath: '/repo'}}], getConfiguration: () => ({get: (_, d) => d})}};
  const context = {require: id => id === 'vscode' ? vscodeStub : id === 'child_process' ? cp : require(id),
    module: {exports: {}}, setTimeout, clearTimeout, setImmediate, process, Buffer};
  vm.runInNewContext(source + '\nmodule.exports.ChatProvider = ChatProvider;', context);
  const state = new Map([['copilotRoundtrip.chats', stored]]);
  const p = new context.module.exports.ChatProvider({extensionPath: '/ext', globalStorageUri: {fsPath: '/gs'},
    workspaceState: {get: (k, d) => state.has(k) ? state.get(k) : d, update: async (k, v) => { state.set(k, v); }}},
    {appendLine() {}, append() {}});
  p.post = () => {};
  p.checkRepo = async () => ({ready: true, message: ''});
  p.spawned = spawned; p.state = state;
  return p;
}

for (const temporaryChat of [true, false]) {
  test(`chats are saved in history when Temporary chat is ${temporaryChat ? 'on' : 'off'}`, async () => {
    const p = provider();
    const realExists = fs.existsSync;
    fs.existsSync = f => /python|playwright-ready/.test(String(f)) || realExists(f);
    try {
      await p.run('Fix history', 'GPT/GPT-6', false, [], temporaryChat);
      await p.run('Follow-up', 'GPT/GPT-6', false, [], temporaryChat);
    } finally { fs.existsSync = realExists; }
    const chats = p.state.get('copilotRoundtrip.chats');
    assert.equal(chats.length, 1);
    assert.deepEqual([...chats[0].messages.map(m => m.role)], ['user', 'assistant', 'user', 'assistant']);
    assert.equal('copilotUrl' in chats[0], false);
    for (const args of p.spawned) {
      assert.ok(!args.includes('--chat-url'));
      assert.equal(args.includes('--no-temporary-chat'), !temporaryChat);
    }
  });
}
