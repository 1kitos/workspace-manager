const vscode = require('vscode');
const path = require('path');

const VIEW_ID = 'workspaceManager.projects';

// ─── Ativação ────────────────────────────────────────────────

let currentView; // vista aberta, para a redesenhar

function activate(context) {
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, { resolveWebviewView }),
    // Cada alteração às pastas do workspace volta a sincronizar
    vscode.workspace.onDidChangeWorkspaceFolders(update)
  );

  // Vigia a pasta Repos: clonar ou apagar um projeto atualiza o workspace
  const repos = findReposFolder();
  if (repos) {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(repos, '*')
    );
    watcher.onDidCreate(update);
    watcher.onDidDelete(update);
    context.subscriptions.push(watcher);
  }

  update(); // apanha os projetos que já lá estavam
}

async function update() {
  try {
    await syncWorkspace();
    await refresh();
  } catch (err) {
    console.error('Workspace Manager:', err);
  }
}

// ─── Vista ───────────────────────────────────────────────────

async function refresh() {
  if (currentView) currentView.webview.html = renderHtml(await listProjects());
}

function resolveWebviewView(view) {
  currentView = view;
  view.webview.options = { enableScripts: true };
  view.onDidDispose(() => { currentView = undefined; });
  view.webview.onDidReceiveMessage(msg => rename(msg.dir, msg.name));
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

// Nome livre: se "api" já existir, fica "api (2)"
function freeName(name, taken) {
  let result = name;
  for (let n = 2; taken.has(result); n++) result = `${name} (${n})`;
  taken.add(result);
  return result;
}

// Deixa as roots iguais ao que está em Repos.
// O VS Code só aceita uma alteração de cada vez: a seguinte é feita
// quando o onDidChangeWorkspaceFolders voltar a chamar o update.
async function syncWorkspace() {
  const repos = findReposFolder();
  if (!repos) return;

  const projects = await listProjects();

  // 1. Acrescenta, de uma só vez, os projetos que ainda não são roots
  const taken = new Set(workspaceFolders().map(f => f.name));
  const missing = projects
    .filter(p => !p.root)
    .map(p => ({ uri: p.uri, name: freeName(p.dir, taken) }));

  if (missing.length) {
    vscode.workspace.updateWorkspaceFolders(workspaceFolders().length, 0, ...missing);
    return;
  }

  // 2. Tira a root de um projeto que foi apagado de Repos
  const dirs = new Set(projects.map(p => p.uri.fsPath));
  const gone = workspaceFolders().find(f =>
    path.relative(repos.uri.fsPath, path.dirname(f.uri.fsPath)) === '' && !dirs.has(f.uri.fsPath));

  if (gone) vscode.workspace.updateWorkspaceFolders(gone.index, 1);
}

// Muda o nome no workspace (a pasta em disco fica igual)
async function rename(dir, newName) {
  const project = (await listProjects()).find(p => p.dir === dir);
  const name = String(newName).trim();
  if (!project?.root || name === project.root.name) return refresh();

  if (!name || workspaceFolders().some(f => f.name === name)) {
    vscode.window.showWarningMessage('Nome vazio ou já usado.');
    return refresh();
  }

  vscode.workspace.updateWorkspaceFolders(project.root.index, 1, { uri: project.uri, name });
}

// ─── HTML ────────────────────────────────────────────────────

function renderHtml(projects) {
  const rows = projects.map(p => `
    <label>
      <span>${esc(p.dir)}</span>
      <input data-dir="${esc(p.dir)}" value="${esc(p.root ? p.root.name : p.dir)}">
    </label>`).join('');

  const empty = findReposFolder()
    ? 'Não há projetos em Repos.'
    : 'Não encontrei a pasta Repos no workspace.';

  return `<!DOCTYPE html>
<html>
<head>
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
  <style>
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 8px; }
    label { display: block; margin-bottom: 10px; }
    span { display: block; opacity: 0.7; margin-bottom: 2px; }
    input {
      box-sizing: border-box; width: 100%; padding: 4px 6px;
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
    document.querySelectorAll('input').forEach(input => {
      // Enter ou sair do campo grava o nome
      input.onchange = () => vscode.postMessage({ dir: input.dataset.dir, name: input.value });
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