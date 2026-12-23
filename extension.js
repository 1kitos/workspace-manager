const vscode = require('vscode');
const path = require('path');

const VIEW_ID = 'workspaceManager.projects';

// ─── Ativação ────────────────────────────────────────────────

function activate(context) {
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, { resolveWebviewView })
  );
}

// ─── Vista ───────────────────────────────────────────────────

function resolveWebviewView(view) {
  view.webview.options = { enableScripts: true };

  const refresh = async () => {
    view.webview.html = renderHtml(await listProjects());
  };

  // Redesenha quando as pastas do workspace ou de Repos mudam
  const listeners = [vscode.workspace.onDidChangeWorkspaceFolders(refresh)];
  const repos = findReposFolder();
  if (repos) {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(repos, '*')
    );
    watcher.onDidCreate(refresh);
    watcher.onDidDelete(refresh);
    listeners.push(watcher);
  }
  view.onDidDispose(() => listeners.forEach(l => l.dispose()));

  view.webview.onDidReceiveMessage(async msg => {
    if (msg.action === 'refresh') return refresh();

    // Procura o projeto pelo nome da pasta em disco
    const project = (await listProjects()).find(p => p.dir === msg.dir);
    if (!project) return;

    if (msg.action === 'name') await setName(project);
    if (msg.action === 'remove') removeFromWorkspace(project);
  });

  refresh();
}

// ─── Projetos ────────────────────────────────────────────────

function workspaceFolders() {
  return vscode.workspace.workspaceFolders || [];
}

// A root que contém os repositórios
function findReposFolder() {
  const name = vscode.workspace.getConfiguration('workspaceManager').get('reposFolder', 'Repos');
  return workspaceFolders().find(f => f.name === name);
}

// Cada subpasta de Repos e, se for root do workspace, o nome que lá tem
async function listProjects() {
  const repos = findReposFolder();
  if (!repos) return [];

  const entries = await vscode.workspace.fs.readDirectory(repos.uri);
  return entries
    .filter(([dir, type]) => type === vscode.FileType.Directory && !dir.startsWith('.'))
    .map(([dir]) => {
      const uri = vscode.Uri.joinPath(repos.uri, dir);
      const root = workspaceFolders().find(f => path.relative(f.uri.fsPath, uri.fsPath) === '');
      return { dir, uri, root };
    });
}

// ─── Alterar o workspace ─────────────────────────────────────

// Muda o nome no workspace (a pasta em disco fica igual)
async function setName(project) {
  const current = project.root ? project.root.name : project.dir;

  const name = await vscode.window.showInputBox({
    prompt: `Nome de "${project.dir}" no workspace`,
    value: current,
    ignoreFocusOut: true,
    validateInput: text => {
      const value = text.trim();
      if (!value) return 'Não pode ficar vazio';
      const taken = workspaceFolders().some(f => f !== project.root && f.name === value);
      return taken ? 'Já existe uma pasta com esse nome' : null;
    }
  });
  if (name === undefined) return;

  // Se já é root, substitui-a; se não é, acrescenta no fim
  const index = project.root ? project.root.index : workspaceFolders().length;
  const ok = vscode.workspace.updateWorkspaceFolders(
    index,
    project.root ? 1 : 0,
    { uri: project.uri, name: name.trim() }
  );
  if (!ok) vscode.window.showErrorMessage('Não foi possível atualizar o workspace.');
}

// Tira a root do workspace (não apaga nada em disco)
function removeFromWorkspace(project) {
  if (project.root) vscode.workspace.updateWorkspaceFolders(project.root.index, 1);
}

// ─── HTML ────────────────────────────────────────────────────

function renderHtml(projects) {
  const rows = projects.map(p => {
    const dir = esc(p.dir);
    const status = p.root ? `No workspace como <b>${esc(p.root.name)}</b>` : 'Só em Repos';
    const actions = p.root
      ? `<button data-action="name" data-dir="${dir}">Mudar nome</button>
         <button data-action="remove" data-dir="${dir}">Tirar</button>`
      : `<button data-action="name" data-dir="${dir}">Adicionar com nome</button>`;

    return `<div class="card"><div class="dir">${dir}</div><div class="status">${status}</div>${actions}</div>`;
  }).join('');

  const empty = findReposFolder()
    ? 'Não há projetos em Repos.'
    : 'Não encontrei a pasta Repos no workspace.';

  return `<!DOCTYPE html>
<html>
<head>
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
  <style>
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 8px; }
    .card { border: 1px solid var(--vscode-widget-border, #444); border-radius: 4px; padding: 8px; margin-bottom: 8px; }
    .dir { font-weight: bold; }
    .status { opacity: 0.7; margin: 4px 0 8px; }
    button {
      border: 0; border-radius: 4px; cursor: pointer; padding: 4px 8px; margin-right: 4px;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
  </style>
</head>
<body>
  ${rows || `<p>${empty}</p>`}
  <button data-action="refresh">Atualizar</button>
  <script>
    const vscode = acquireVsCodeApi();
    document.querySelectorAll('button').forEach(b => {
      b.onclick = () => vscode.postMessage({ action: b.dataset.action, dir: b.dataset.dir });
    });
  </script>
</body>
</html>`;
}

// Escapa texto antes de o meter no HTML
function esc(s) {
  return s.replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { activate };
