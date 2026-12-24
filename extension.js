
const vscode = require('vscode');
const path = require('path');

const VIEW_ID = 'workspaceManager.projects';

const COLORS = [
  ['color1', 'Cinzento', '#DADCE0'],
  ['color2', 'Azul', '#8AB4F8'],
  ['color3', 'Vermelho', '#F28B82'],
  ['color4', 'Amarelo', '#FDD663'],
  ['color5', 'Verde', '#81C995'],
  ['color6', 'Rosa', '#FF8BCB'],
  ['color7', 'Roxo', '#C58AF9'],
  ['color8', 'Ciano', '#78D9EC'],
  ['color9', 'Laranja', '#FCAD70']
];

let currentView;
let updateRunning = false;
let updatePending = false;

let messageQueue = Promise.resolve();

function activate(context) {
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, {
      resolveWebviewView
    }),

    vscode.workspace.onDidChangeWorkspaceFolders(update),

    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('tabPalette.folderRules')) {
        refresh();
      }
    })
  );

  const repos = findReposFolder();

  if (repos) {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(repos, '*')
    );

    watcher.onDidCreate(update);
    watcher.onDidDelete(update);

    context.subscriptions.push(watcher);
  }

  context.subscriptions.push(
    vscode.window.registerUriHandler({
      handleUri(uri) {
        if (uri.path === '/reload') {
          vscode.commands.executeCommand('workbench.action.reloadWindow');
        }
      }
    })
  );

  openRepoTerminals().catch(err => console.error('Terminais:', err));

  update();

}

async function update() {
  if (updateRunning) {
    updatePending = true;
    return;
  }

  updateRunning = true;

  try {
    do {
      updatePending = false;
      await syncWorkspace();
      await refresh();
    } while (updatePending);
  } catch (err) {
    console.error('Workspace Manager:', err);
    vscode.window.showErrorMessage(
      `Workspace Manager: ${err.message}`
    );
  } finally {
    updateRunning = false;
  }
}

// ─── Vista ───────────────────────────────────────────────

async function refresh() {
  if (!currentView) return;

  try {
    const projects = await listProjects();
    currentView.webview.html = renderHtml(projects);
  } catch (err) {
    console.error('Workspace Manager refresh:', err);

    currentView.webview.html = `
      <!DOCTYPE html>
      <html>
        <body style="color: var(--vscode-foreground); padding: 12px;">
          <h3>Erro ao carregar projetos</h3>
          <p>${esc(err.message)}</p>
        </body>
      </html>
    `;
  }
}

async function resolveWebviewView(view) {
  currentView = view;

  view.webview.options = {
    enableScripts: true
  };

  view.onDidDispose(() => {
    if (currentView === view) {
      currentView = undefined;
    }
  });

  view.webview.onDidReceiveMessage(msg => {
    messageQueue = messageQueue.then(async () => {
      try {
        if (msg.field === 'name') {
          await rename(msg.dir, msg.value);
        } else {
          await setRule(msg.dir, msg.field, msg.value);
        }
      } catch (err) {
        console.error('Workspace Manager:', err);
        vscode.window.showErrorMessage(`Workspace Manager: ${err.message}`);
      }

      await refresh();
    });
  });

  await refresh();
}

// ─── Projetos ────────────────────────────────────────────

function workspaceFolders() {
  return vscode.workspace.workspaceFolders || [];
}

function findReposFolder() {
  const name = vscode.workspace
    .getConfiguration('workspaceManager')
    .get('reposFolder', 'Repos');

  return workspaceFolders().find(f => f.name === name);
}

async function listProjects() {
  const repos = findReposFolder();

  if (!repos) return [];

  const entries = await vscode.workspace.fs.readDirectory(repos.uri);

  return entries
    .filter(([dir, type]) =>
      type === vscode.FileType.Directory &&
      !dir.startsWith('.')
    )
    .map(([dir]) => {
      const uri = vscode.Uri.joinPath(repos.uri, dir);

      const root = workspaceFolders().find(f =>
        f.uri.toString() === uri.toString()
      );

      return { dir, uri, root };
    });
}

// ─── Workspace ───────────────────────────────────────────

function freeName(name, taken) {
  let result = name;

  for (let n = 2; taken.has(result); n++) {
    result = `${name} (${n})`;
  }

  taken.add(result);
  return result;
}

async function syncWorkspace() {
  const repos = findReposFolder();

  if (!repos) return;

  const projects = await listProjects();
  const folders = workspaceFolders();

  const taken = new Set(folders.map(f => f.name));

  const missing = projects
    .filter(p => !p.root)
    .map(p => ({
      uri: p.uri,
      name: freeName(p.dir, taken)
    }));

  if (missing.length) {
    vscode.workspace.updateWorkspaceFolders(
      folders.length,
      0,
      ...missing
    );
    return;
  }

  const dirs = new Set(
    projects.map(p => p.uri.toString())
  );

  const gone = folders.find(f =>
    f.uri.toString() !== repos.uri.toString() &&
    path.dirname(f.uri.fsPath) === repos.uri.fsPath &&
    !dirs.has(f.uri.toString())
  );

  if (gone) {
    vscode.workspace.updateWorkspaceFolders(gone.index, 1);
  }
}

// ─── Regras Tab Palette ──────────────────────────────────

function getRules() {
  return vscode.workspace
    .getConfiguration('tabPalette')
    .get('folderRules', []);
}

async function saveRules(rules) {
  await vscode.workspace
    .getConfiguration('tabPalette')
    .update(
      'folderRules',
      rules,
      vscode.ConfigurationTarget.Workspace
    );
}

async function rename(dir, newName) {
  const project = (await listProjects())
    .find(p => p.dir === dir);

  const name = String(newName).trim();

  if (!project?.root || name === project.root.name) {
    return;
  }

  if (!name || workspaceFolders().some(f => f.name === name)) {
    vscode.window.showWarningMessage(
      'Nome vazio ou já usado.'
    );
    return;
  }

  const oldName = project.root.name;
  const rules = getRules();

  if (rules.some(r => r.folder === oldName)) {
    await saveRules(
      rules.map(r =>
        r.folder === oldName
          ? { ...r, folder: name }
          : r
      )
    );
  }

  vscode.workspace.updateWorkspaceFolders(
    project.root.index,
    1,
    {
      uri: project.uri,
      name
    }
  );
}

async function setRule(dir, field, value) {
  const project = (await listProjects())
    .find(p => p.dir === dir);

  if (!project?.root || !['group', 'color'].includes(field)) {
    return;
  }

  const folder = project.root.name;
  const rules = getRules();

  const current = rules.find(r => r.folder === folder) || {
    folder,
    group: project.dir
  };

  const rule = {
    ...current,
    [field]: String(value).trim()
  };

  if (!rule.color) delete rule.color;

  const others = rules.filter(
    r => r.folder && r.folder !== folder
  );

  await saveRules(
    rule.group ? [...others, rule] : others
  );
}

// ─── HTML ────────────────────────────────────────────────

function renderHtml(projects) {
  const rules = getRules();

  const rows = projects.map(p => {
    const name = p.root ? p.root.name : p.dir;
    const rule = rules.find(r => r.folder === name) || {};
    const dir = esc(p.dir);

    const hex = COLORS.find(c => c[0] === rule.color)?.[2]
      || 'transparent';

    const options = [
      '<option value="">Automática</option>',
      ...COLORS.map(([id, label]) =>
        `<option value="${id}" ${id === rule.color ? 'selected' : ''
        }>${label}</option>`
      )
    ].join('');

    return `
      <details data-dir="${dir}" style="border-left-color: ${hex}" open>
        <summary>${dir}</summary>

        <div class="fields">
          <label class="name">
            <span>Nome no workspace</span>
            <input data-dir="${dir}" data-field="name" value="${esc(name)}">
          </label>

          <label class="group">
            <span>Nome da tab</span>
            <input data-dir="${dir}" data-field="group"
              value="${esc(rule.group || '')}" placeholder="Sem grupo">
          </label>

          <label class="color">
            <span>Cor</span>
            <select data-dir="${dir}" data-field="color">${options}</select>
          </label>
        </div>
      </details>
    `;
  }).join('');

  const empty = findReposFolder()
    ? 'Não há projetos em Repos.'
    : 'Não encontrei a pasta Repos no workspace.';

  return `<!DOCTYPE html>
<html>
<head>
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">

  <style>
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-foreground);
      padding: 6px 8px;
    }

    details {
      border-left: 3px solid transparent;
      padding-left: 8px;
      margin-bottom: 8px;
    }

    summary {
      font-weight: bold;
      cursor: pointer;
      padding: 2px 0;
    }

    .fields {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      padding-top: 4px;
    }

    .name  { flex: 0 1 220px; }
    .group { flex: 0 1 160px; }
    .color { flex: 0 1 130px; }

    span {
      display: block;
      opacity: 0.7;
      margin-bottom: 2px;
      font-size: 0.9em;
    }

    input, select {
      box-sizing: border-box;
      width: 100%;
      height: 26px;
      padding: 2px 6px;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, #444);
    }
  </style>
</head>

<body>
  ${rows || `<p>${empty}</p>`}

  <script>
    const vscode = acquireVsCodeApi();

    // Lembra quais os projetos fechados, mesmo depois de redesenhar.
    const closed = new Set(vscode.getState()?.closed || []);

    document.querySelectorAll('details').forEach(el => {
      el.open = !closed.has(el.dataset.dir);

      el.ontoggle = () => {
        if (el.open) closed.delete(el.dataset.dir);
        else closed.add(el.dataset.dir);

        vscode.setState({ closed: [...closed] });
      };
    });

    document.querySelectorAll('input, select').forEach(el => {
      el.onchange = () => {
        vscode.postMessage({
          dir: el.dataset.dir,
          field: el.dataset.field,
          value: el.value
        });
      };
    });
  </script>
</body>
</html>`;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[c]
  );
}

async function openRepoTerminals() {
  // Espera que o VS Code restaure os terminais da sessão anterior.
  await new Promise(resolve => setTimeout(resolve, 2000));

  const existing = new Set(vscode.window.terminals.map(t => t.name));

  for (const p of await listProjects()) {
    const name = p.root ? p.root.name : p.dir;

    if (!existing.has(name)) {
      vscode.window.createTerminal({ name, cwd: p.uri });
    }
  }

  await vscode.commands.executeCommand('workbench.action.terminal.focus');
}

module.exports = { activate };
