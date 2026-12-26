'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const core = require('./core');

function activate(context) {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder || folder.uri.scheme !== 'file') return;
  const root = folder.uri.fsPath;
  const out = vscode.window.createOutputChannel('Rojo Mapper');
  const cfg = () => vscode.workspace.getConfiguration('rojoMapper');
  const rel = (uri) => path.relative(root, uri.fsPath).split(path.sep).join('/');
  const uri = (file) => vscode.Uri.file(path.join(root, file));
  const fail = (e) => { out.appendLine(String(e.stack || e)); vscode.window.showErrorMessage(`Rojo Mapper: ${e.message}`); };

  // run all actions one after another
  let queue = Promise.resolve();
  const run = (fn) => (queue = queue.then(fn).catch(fail));

  async function sync() {
    if (!fs.existsSync(path.join(root, 'src'))) return;
    const { renames, conflicts } = core.initRenames(root);
    for (const [from, to] of renames) {
      const doc = vscode.workspace.textDocuments.find((d) => rel(d.uri) === from);
      if (doc?.isDirty) await doc.save();
      await vscode.workspace.fs.rename(uri(from), uri(to));
      out.appendLine(`Renamed: ${from} -> ${to}`);
    }
    for (const [from] of conflicts) vscode.window.showWarningMessage(`Rojo Mapper: ${from} and its script variant both exist.`);

    const file = path.join(root, 'default.project.json');
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const after = JSON.stringify(core.buildProject(root, before ? JSON.parse(before) : null), null, 2) + '\n';
    if (before !== after) fs.writeFileSync(file, after);
  }

  async function fixFiles(targets, moved) {
    const files = core.walk(root);
    const edit = new vscode.WorkspaceEdit();
    const changed = [];
    for (const file of targets || files) {
      const doc = await vscode.workspace.openTextDocument(uri(file));
      const { text, warnings } = core.rewrite(doc.getText(), file, files, { moved });
      warnings.forEach((w) => out.appendLine(`${file}: ${w}`));
      if (warnings.length) out.show(true);
      if (text === doc.getText()) continue;
      edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
      changed.push(doc);
    }
    if (!changed.length) return;
    await vscode.workspace.applyEdit(edit);
    for (const doc of changed) await doc.save();
  }

  let timer;
  const schedule = () => {
    if (!cfg().get('autoSync')) return;
    clearTimeout(timer);
    timer = setTimeout(() => run(sync), 300);
  };
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, 'src/**'), false, true, false);
  watcher.onDidCreate(schedule);
  watcher.onDidDelete(schedule);

  context.subscriptions.push(
    out, watcher,
    vscode.workspace.onDidRenameFiles((e) => {
      const pairs = e.files.map((f) => [rel(f.oldUri), rel(f.newUri)]).filter(([a]) => a.startsWith('src/'));
      if (!pairs.length) return;
      const moved = new Map();
      for (const file of core.walk(root)) {
        for (const [from, to] of pairs) {
          if (file === to || file.startsWith(to + '/')) moved.set(file, from + file.slice(to.length));
        }
      }
      if (moved.size) run(() => fixFiles(null, moved)).then(schedule);
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      const file = rel(doc.uri);
      if (cfg().get('fixRequiresOnSave') && file.startsWith('src/') && /\.luau?$/.test(file)) run(() => fixFiles([file]));
    }),
    vscode.commands.registerCommand('rojoMapper.sync', () => run(sync)),
    vscode.commands.registerCommand('rojoMapper.fixRequires', () => run(() => fixFiles())),
    vscode.commands.registerCommand('rojoMapper.newSystem', async () => {
      const name = await vscode.window.showInputBox({
        prompt: 'System name',
        validateInput: (v) => (/^[A-Za-z_]\w*$/.test(v) ? null : 'Only letters, numbers and _'),
      });
      if (!name) return;
      await run(async () => {
        for (const side of ['Client', 'Server']) {
          const dir = path.join(root, 'src/Systems', name, side);
          fs.mkdirSync(dir, { recursive: true });
          const init = path.join(dir, `init.${side.toLowerCase()}.luau`);
          if (!fs.existsSync(init)) fs.writeFileSync(init, '--!strict\n');
        }
        await sync();
      });
    })
  );
  if (cfg().get('autoSync')) run(sync);
}

module.exports = { activate, deactivate() {} };
