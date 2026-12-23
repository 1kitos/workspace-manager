import { isGroupColor } from './model';

const vscode = require('vscode');
const path = require('path');


const VIEW_ID = 'workspaceManager.projects';

// Cores do Tab Palette: [id, nome mostrado, hex do tema escuro]
const COLORS = [
  ['color1', 'Cinzento', '#DADCE0'], ['color2', 'Azul', '#8AB4F8'], ['color3', 'Vermelho', '#F28B82'],
  ['color4', 'Amarelo', '#FDD663'], ['color5', 'Verde', '#81C995'], ['color6', 'Rosa', '#FF8BCB'],
  ['color7', 'Roxo', '#C58AF9'], ['color8', 'Ciano', '#78D9EC'], ['color9', 'Laranja', '#FCAD70']
];

// ─── Ativação ────────────────────────────────────────────────

let currentView; // vista aberta, para a redesenhar

function activate(context) {
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, { resolveWebviewView }),
    // Cada alteração às pastas do workspace volta a sincronizar
    vscode.workspace.onDidChangeWorkspaceFolders(update),
    // Regras editadas à mão também atualizam a vista
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('tabPalette.folderRules')) refresh();
    })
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
  view.webview.onDidReceiveMessage(async msg => {
    try {
      if (msg.field === 'name') await rename(msg.dir, msg.value);
      else await setRule(msg.dir, msg.field, msg.value);
    } catch (err) {
      vscode.window.showErrorMessage(`Workspace Manager: ${err.message}`);
      refresh();
    }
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

  // A regra das tabs usa o nome no workspace, por isso muda junto
  const oldName = project.root.name;
  if (getRules().some(r => r.folder === oldName)) {
    await saveRules(getRules().map(r => (r.folder === oldName ? { ...r, folder: name } : r)));
  }

  vscode.workspace.updateWorkspaceFolders(project.root.index, 1, { uri: project.uri, name });
}

// ─── Regras do Tab Palette ───────────────────────────────────

function getRules() {
  return vscode.workspace.getConfiguration('tabPalette').get('folderRules', []);
}

function saveRules(rules) {
  return vscode.workspace
    .getConfiguration('tabPalette')
    .update('folderRules', rules, vscode.ConfigurationTarget.Workspace);
}

// Muda o nome da tab ('group') ou a cor ('color') de um projeto.
// Sem nome de tab, o projeto fica sem regra.
async function setRule(dir, field, value) {
  const project = (await listProjects()).find(p => p.dir === dir);
  if (!project?.root || !['group', 'color'].includes(field)) return;

  const folder = project.root.name;
  const current = getRules().find(r => r.folder === folder) || { folder, group: project.dir, color: 'color2' };
  const rule = { ...current, [field]: String(value).trim() };

  // Mantém as outras regras e limpa as que não têm pasta
  const others = getRules().filter(r => r.folder && r.folder !== folder);
  await saveRules(rule.group ? [...others, rule] : others);
}

// ─── HTML ────────────────────────────────────────────────────

function renderHtml(projects) {
  const rules = getRules();

  const rows = projects.map(p => {
    const name = p.root ? p.root.name : p.dir;
    const rule = rules.find(r => r.folder === name) || {};
    const dir = esc(p.dir);
    const hex = (COLORS.find(c => c[0] === rule.color) || [])[2] || 'transparent';

    const options = ['<option value="">Automática</option>', ...COLORS.map(([id, label]) =>
      `<option value="${id}" ${id === rule.color ? 'selected' : ''}>${label}</option>`)].join('');

    return `
    <div class="card" style="border-left-color: ${hex}">
      <div class="dir">${dir}</div>
      <label><span>Nome no workspace</span>
        <input data-dir="${dir}" data-field="name" value="${esc(name)}"></label>
      <label><span>Nome da tab</span>
        <input data-dir="${dir}" data-field="group" value="${esc(rule.group || '')}" placeholder="Sem grupo"></label>
      <label><span>Cor</span>
        <select data-dir="${dir}" data-field="color">${options}</select></label>
    </div>`;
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
    .card { border-left: 3px solid transparent; padding-left: 8px; margin-bottom: 16px; }
    .dir { font-weight: bold; margin-bottom: 6px; }
    label { display: block; margin-bottom: 6px; }
    span { display: block; opacity: 0.7; margin-bottom: 2px; }
    input, select {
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
    document.querySelectorAll('input, select').forEach(el => {
      // Enter, sair do campo ou escolher uma cor grava logo
      el.onchange = () => vscode.postMessage({ dir: el.dataset.dir, field: el.dataset.field, value: el.value });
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
