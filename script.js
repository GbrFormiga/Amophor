const $ = id => document.getElementById(id);
const KEY = "amophor_data_v1";
const W = 5000;
const H = 3500;
const CELL = 40;

const uid = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : Date.now().toString(36) +
      Math.random().toString(36).slice(2);

let data;
try {
  data = JSON.parse(localStorage.getItem(KEY));
} catch {
  data = null;
}
if (!data || !Array.isArray(data.projects)) {
  data = { projects: [] };
}

let projectId = null;
let currentId = null;
let tool = "select";
let selected = null;
let selectedIds = new Set();
let connectFrom = null;
let zoom = .75;
let panX = 0;
let panY = 0;
let gesture = null;
let stroke = null;
let painting = false;
let lastPaintPoint = null;
let history = [];
let modalAction = null;
let saveTimer = null;
let clipboard = null;
let pasteOffset = 0;

const viewport = $("viewport");
const board = $("board");
const canvas = $("drawingCanvas");
const ctx = canvas.getContext("2d");
const layer = $("objectLayer");
const lines = $("connectionLayer");
const marqueeBox = $("marqueeBox");
const selectionBox = $("selectionBox");
const groupResizeHandle = $("groupResizeHandle");
const eraserCursor = $("eraserCursor");
let lastPointerPosition = null;

// SALVAMENTO

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch (error) {
      console.error(error);
      alert("Armazenamento cheio. Exporte um backup.");
    }
  }, 300);
}

function saveNow() {
  clearTimeout(saveTimer);
  localStorage.setItem(KEY, JSON.stringify(data));
}

function esc(value) {
  return String(value).replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[c]);
}

function validColor(color, fallback = "#805b91") {
  return /^#[0-9a-f]{6}$/i.test(color || "")
    ? color : fallback;
}

function isDarkColor(hex) {
  const rgb = validColor(hex).slice(1)
    .match(/../g)
    .map(v => parseInt(v, 16));

  return (
    rgb[0] * .299 +
    rgb[1] * .587 +
    rgb[2] * .114
  ) < 155;
}

// TRANSFERÊNCIA DE PROJETOS E CONTEÚDO

let transferAction = "export";

function updateTransferDialog() {
  const kind = $("transferKind").value;
  const descriptions = {
    backup: "Exporta ou mescla todos os projetos do arquivo.",
    project: "Transfere o projeto que está aberto no momento.",
    folder: "Transfere a pasta atualmente aberta.",
    workspace: "Transfere o workspace atualmente aberto."
  };

  $("transferTitle").textContent =
    transferAction === "export" ? "Exportar conteúdo" : "Importar conteúdo";
  $("runTransfer").textContent =
    transferAction === "export" ? "Exportar" : "Escolher arquivo";
  $("transferDescription").textContent = descriptions[kind];

  [...$("transferKind").options].forEach(option => {
    option.disabled = false;
    if (transferAction !== "export") return;
    if (option.value === "project") option.disabled = !project();
    if (option.value === "folder") {
      option.disabled = currentNode()?.type !== "folder";
    }
    if (option.value === "workspace") {
      option.disabled = currentNode()?.type !== "workspace";
    }
  });
}

function openTransferDialog(action) {
  transferAction = action;
  const kind = workspace() ? "workspace" :
    currentNode()?.type === "folder" ? "folder" :
    project() ? "project" : "backup";
  $("transferKind").value = action === "export" ? kind : "backup";
  updateTransferDialog();
  $("transferDialog").showModal();
}

function downloadJson(value, filename) {
  const blob = new Blob(
    [JSON.stringify(value, null, 2)],
    { type: "application/json" }
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportTransfer() {
  const kind = $("transferKind").value;
  let item;

  if (kind === "backup") {
    downloadJson(data, "amophor-backup.json");
    return;
  }

  if (kind === "project") item = project();
  if (kind === "folder" || kind === "workspace") {
    item = currentNode();
  }

  if (!item || (kind !== "project" && item.type !== kind)) {
    alert("Abra o conteúdo que deseja exportar primeiro.");
    return;
  }

  downloadJson(
    { format: "amophor-item-v1", kind, item },
    `amophor-${kind}-${item.name.replace(/[^a-z0-9_-]+/gi, "-")}.json`
  );
}

$("exportBtn").onclick = () => openTransferDialog("export");
$("importBtn").onclick = () => openTransferDialog("import");
$("transferKind").onchange = updateTransferDialog;
$("cancelTransfer").onclick = () => $("transferDialog").close();

$("runTransfer").onclick = () => {
  if (transferAction === "export") {
    exportTransfer();
    $("transferDialog").close();
  } else {
    $("transferDialog").close();
    $("backupInput").click();
  }
};

$("backupInput").onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const imported = JSON.parse(await file.text());
    const additions = [];
    let targetNode = null;
    let importedNode = null;

    if (imported.format === "amophor-item-v1") {
      const { kind, item } = imported;
      const isProject = kind === "project" && item?.children;
      const validNode = ["folder", "workspace"].includes(kind) &&
        item?.type === kind;
      if (!isProject && !validNode) throw new Error("Arquivo inválido");

      const copy = cloneNodeWithFreshIds(item);
      if (kind === "project") {
        additions.push(copy);
      } else {
        targetNode = currentNode()?.type === "folder"
          ? currentNode()
          : project();
        if (!targetNode) throw new Error("Abra um projeto antes de importar");
        importedNode = copy;
      }
    } else if (Array.isArray(imported.projects)) {
      imported.projects.forEach(p => additions.push(cloneNodeWithFreshIds(p)));
    } else {
      throw new Error("Arquivo inválido");
    }

    const oldProjects = data.projects;
    const oldChildren = targetNode?.children;
    if (targetNode) {
      targetNode.children = [...targetNode.children, importedNode];
    }
    data.projects = [...oldProjects, ...additions];
    try {
      migrateData();
      saveNow();
    } catch (error) {
      data.projects = oldProjects;
      if (targetNode) targetNode.children = oldChildren;
      throw error;
    }

    if (workspace()) openWorkspace(false);
    else if (project()) openFolderView();
    else home();
  } catch (error) {
    console.error(error);
    alert("Não foi possível importar este arquivo.");
  } finally {
    e.target.value = "";
  }
};

// PROJETOS, PASTAS E WORKSPACES

function makeFolder(name) {
  return {
    id: uid(), type: "folder",
    name, cover: null, children: []
  };
}

function makeWorkspace(name) {
  return {
    id: uid(), type: "workspace",
    name, cover: null,
    objects: [], strokes: [],
    connections: [], cells: []
  };
}

function project() {
  return data.projects.find(p => p.id === projectId);
}

function findNode(nodes, id) {
  for (const n of nodes || []) {
    if (n.id === id) return n;
    if (n.type === "folder") {
      const result = findNode(n.children, id);
      if (result) return result;
    }
  }
  return null;
}

function currentNode() {
  return currentId
    ? findNode(project()?.children, currentId)
    : null;
}

function workspace() {
  const n = currentNode();
  return n?.type === "workspace" ? n : null;
}

function container() {
  const n = currentNode();
  return n?.type === "folder" ? n : project();
}

function removeNode(nodes, id) {
  const i = nodes.findIndex(n => n.id === id);
  if (i >= 0) {
    nodes.splice(i, 1);
    return true;
  }
  for (const n of nodes) {
    if (n.type === "folder" &&
        removeNode(n.children, id)) return true;
  }
  return false;
}

function cloneNodeWithFreshIds(source) {
  const copy = JSON.parse(JSON.stringify(source));

  function visit(node) {
    node.id = uid();

    if (node.type === "workspace") {
      const objectIds = new Map();
      (node.objects || []).forEach(o => {
        const oldId = o.id;
        o.id = uid();
        objectIds.set(oldId, o.id);
      });
      (node.connections || []).forEach(c => {
        c.id = uid();
        c.from = objectIds.get(c.from) || c.from;
        c.to = objectIds.get(c.to) || c.to;
      });
      (node.strokes || []).forEach(s => { s.id = uid(); });
      (node.cells || []).forEach(c => { c.id = uid(); });
    } else if (node.type === "folder") {
      (node.children || []).forEach(visit);
    } else if (Array.isArray(node.children)) {
      node.children.forEach(visit);
    }
  }

  visit(copy);
  return copy;
}

// COMPATIBILIDADE COM BACKUPS ANTIGOS

function migrateBlocks(old, target) {
  (old.blocks || []).forEach((b, i) => {
    if (["text", "mixed"].includes(b.type)) {
      target.objects.push({
        id: uid(),
        type: "text",
        title: b.title || "Anotação",
        text: b.text || "",
        minimized: !!b.minimized,
        x: 200 + i % 4 * 350,
        y: 180 + Math.floor(i / 4) * 300,
        w: 320,
        h: b.minimized ? 100 : 260,
        color: "#302a36",
        fontSize: 17,
        transparent: false
      });
    }

    const images = b.drawing?.images ||
      (b.image ? [{ src: b.image }] : []);

    images.forEach((im, j) => {
      if (!im.src) return;
      target.objects.push({
        id: uid(), type: "image",
        src: im.src,
        x: 250 + j * 70,
        y: 500 + i * 120,
        w: im.width || 400,
        h: im.height || 250
      });
    });

    (b.drawing?.actions || []).forEach(a => {
      target.strokes.push({
        id: uid(),
        color: a.color || "#805b91",
        size: a.size || 4,
        points: a.points || []
      });
    });
  });
}

function migrateFolder(old) {
  const f = makeFolder(old.name || "Pasta");
  f.id = old.id || uid();
  f.cover = old.cover || null;
  f.children = (old.children || old.folders || [])
    .map(migrateFolder);

  if (
    old.objects?.length ||
    old.strokes?.length ||
    old.blocks?.length
  ) {
    const w = makeWorkspace("Painel original");
    w.objects = old.objects || [];
    w.strokes = old.strokes || [];
    migrateBlocks(old, w);
    f.children.unshift(w);
  }
  return f;
}

function migrateData() {
  data.projects.forEach(p => {
    if (!Array.isArray(p.children)) {
      p.children = (p.folders || []).map(migrateFolder);

      if (
        p.objects?.length ||
        p.strokes?.length ||
        p.blocks?.length
      ) {
        const w = makeWorkspace("Painel principal");
        w.objects = p.objects || [];
        w.strokes = p.strokes || [];
        migrateBlocks(p, w);
        p.children.unshift(w);
      }

      delete p.folders;
      delete p.objects;
      delete p.strokes;
      delete p.blocks;
    }

    function visit(nodes) {
      nodes.forEach(n => {
        if (n.type === "workspace") {
          n.objects ||= [];
          n.strokes ||= [];
          n.connections ||= [];
          n.cells ||= [];
          n.strokes.forEach(s => { s.id ||= uid(); });
          n.cells.forEach(c => { c.id ||= uid(); });

          n.objects.forEach(o => {
            if (o.type === "text") {
              o.fontSize ??= 17;
              o.transparent ??= false;
              o.color ||= "#302a36";
            }
          });
        } else if (n.type === "folder") {
          n.children ||= [];
          visit(n.children);
        }
      });
    }

    visit(p.children);
  });
}

migrateData();

// JANELA DE NOMES

function openDialog(title, value, callback) {
  $("dialogTitle").textContent = title;
  $("nameInput").value = value || "";
  modalAction = callback;
  $("nameDialog").showModal();
  $("nameInput").focus();
}

$("nameForm").onsubmit = e => {
  e.preventDefault();
  const name = $("nameInput").value.trim();
  if (!name) return;
  $("nameDialog").close();
  modalAction?.(name);
};

$("cancelDialog").onclick = () =>
  $("nameDialog").close();

// NAVEGAÇÃO

function showView(id) {
  [
    "projectsView", "folderView",
    "workspaceView", "aboutView"
  ].forEach(v => {
    $(v).classList.toggle("hidden", v !== id);
  });
}

function updateHeader() {
  const p = project();
  const n = currentNode();

  $("breadcrumbs").textContent = p
    ? "Meus projetos / " + p.name +
      (n ? " / " + n.name : "")
    : "Meus projetos";

  $("renameBtn").classList.toggle("hidden", !p);
  $("deleteBtn").classList.toggle("hidden", !p);
}

function makeCard(item, type, onOpen) {
  const el = document.createElement("div");
  el.className = "item-card " + type + "-card";

  const cover = document.createElement("div");
  cover.className = "item-cover";

  if (item.cover) {
    const img = document.createElement("img");
    img.src = item.cover;
    img.alt = item.name;
    cover.append(img);
  } else {
    cover.textContent =
      type === "folder" ? "📁" :
      type === "workspace" ? "▧" : "✿";
  }

  const info = document.createElement("div");
  info.className = "item-info";
  info.innerHTML = `
    <h3>${esc(item.name)}</h3>
    <p>${
      type === "folder" ? "Pasta" :
      type === "workspace" ? "Workspace visual" :
      "Projeto"
    }</p>
  `;

  cover.onclick = info.onclick = onOpen;

  const actions = document.createElement("div");
  actions.className = "item-actions";

  const button = document.createElement("button");
  button.className = "secondary";
  button.textContent = "Alterar miniatura";

  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.hidden = true;

  button.onclick = () => input.click();

  input.onchange = async () => {
    if (!input.files[0]) return;
    try {
      item.cover = await readImage(input.files[0], 900);
      save();
      if (type === "project") home();
      else openFolderView();
    } catch {
      alert("Não foi possível carregar a miniatura.");
    }
  };

  actions.append(button, input);

  if (type === "workspace") {
    const duplicate = document.createElement("button");
    duplicate.className = "secondary duplicate-workspace";
    duplicate.textContent = "Duplicar workspace";
    duplicate.onclick = () => {
      const copy = cloneNodeWithFreshIds(item);
      copy.name = `${item.name} (cópia)`;
      container().children.push(copy);
      save();
      openFolderView();
    };
    actions.append(duplicate);
  }

  el.append(cover, info, actions);
  return el;
}

function home() {
  projectId = null;
  currentId = null;
  selected = null;
  selectedIds.clear();

  showView("projectsView");
  updateHeader();
  $("tree").innerHTML = "";

  const grid = $("projectGrid");
  grid.innerHTML = "";

  if (!data.projects.length) {
    grid.innerHTML =
      '<div class="empty">Crie seu primeiro projeto.</div>';
  }

  data.projects.forEach(p => {
    grid.append(
      makeCard(p, "project", () => openProject(p.id))
    );
  });

  closeMobileSidebar();
}

$("homeBtn").onclick = home;

$("newProjectBtn").onclick = () => {
  openDialog("Novo projeto", "", name => {
    const p = {
      id: uid(), name, cover: null, children: []
    };
    data.projects.push(p);
    save();
    openProject(p.id);
  });
};

function openProject(id) {
  projectId = id;
  currentId = null;
  openFolderView();
}

function openNode(id) {
  currentId = id;
  if (currentNode()?.type === "workspace") {
    openWorkspace(true);
  } else {
    openFolderView();
  }
}

function renderTree() {
  const tree = $("tree");
  tree.innerHTML = "";

  const p = project();
  if (!p) return;

  const root = document.createElement("button");
  root.className = "tree-item";
  root.textContent = "▣ " + p.name;
  root.onclick = () => {
    currentId = null;
    openFolderView();
  };
  tree.append(root);

  function walk(nodes, depth) {
    nodes.forEach(n => {
      const b = document.createElement("button");
      b.className = "tree-item";
      b.style.paddingLeft = 12 + depth * 13 + "px";
      b.textContent =
        (n.type === "folder" ? "▸ " : "▧ ") + n.name;
      b.title = n.name;
      b.classList.toggle("active", n.id === currentId);
      b.onclick = () => openNode(n.id);
      tree.append(b);

      if (n.type === "folder") {
        walk(n.children, depth + 1);
      }
    });
  }

  walk(p.children, 1);
}

function openFolderView() {
  showView("folderView");
  updateHeader();
  renderTree();

  const parent = container();
  if (!parent) return home();

  $("folderTitle").textContent = parent.name;

  const grid = $("folderGrid");
  grid.innerHTML = "";

  const children = parent.children || [];
  if (!children.length) {
    grid.innerHTML =
      '<div class="empty">Esta pasta está vazia.</div>';
  }

  [...children]
    .sort((a, b) =>
      a.type === b.type ? 0 :
      a.type === "folder" ? -1 : 1
    )
    .forEach(n => {
      grid.append(
        makeCard(n, n.type, () => openNode(n.id))
      );
    });

  closeMobileSidebar();
}

$("newFolderBtn").onclick = () => {
  openDialog("Nova pasta", "", name => {
    container().children.push(makeFolder(name));
    save();
    openFolderView();
  });
};

$("newWorkspaceBtn").onclick = () => {
  openDialog("Novo workspace", "", name => {
    const w = makeWorkspace(name);
    container().children.push(w);
    save();
    openNode(w.id);
  });
};

$("renameBtn").onclick = () => {
  const target = currentNode() || project();
  if (!target) return;

  openDialog("Renomear", target.name, name => {
    target.name = name;
    save();
    if (workspace()) openWorkspace(false);
    else openFolderView();
  });
};

$("deleteBtn").onclick = () => {
  const target = currentNode() || project();
  if (!target ||
      !confirm(`Excluir "${target.name}" e tudo dentro?`)) {
    return;
  }

  if (!currentId) {
    data.projects = data.projects.filter(
      p => p.id !== projectId
    );
    save();
    home();
  } else {
    removeNode(project().children, currentId);
    currentId = null;
    save();
    openFolderView();
  }
};

$("aboutBtn").onclick = () => {
  showView("aboutView");
  $("breadcrumbs").textContent = "Sobre o Amophor";
  $("renameBtn").classList.add("hidden");
  $("deleteBtn").classList.add("hidden");
  closeMobileSidebar();
};

// BARRAS RETRÁTEIS

function isMobile() {
  return matchMedia("(max-width: 600px)").matches;
}

function closeMobileSidebar() {
  if (isMobile()) $("app").classList.add("collapsed");
}


$("sidebarBtn").onclick = () => {
  const app = $("app");

  if (app.classList.contains("sidebar-hidden")) {
    app.classList.remove("sidebar-hidden", "collapsed");
  } else if (isMobile()) {
    app.classList.toggle("collapsed");
  } else if (app.classList.contains("collapsed")) {
    app.classList.add("sidebar-hidden");
  } else {
    app.classList.add("collapsed");
  }

  localStorage.setItem(
    "amophor_sidebar",
    app.classList.contains("collapsed") ? "1" : "0"
  );

  localStorage.setItem(
    "amophor_sidebar_hidden",
    app.classList.contains("sidebar-hidden") ? "1" : "0"
  );

  updateFloatingButtons();
};

if (
  isMobile() ||
  localStorage.getItem("amophor_sidebar") === "1"
) {
  $("app").classList.add("collapsed");
}


function toggleBar(id, buttonId, key, upWhenOpen) {
  const collapsed =
    $(id).classList.toggle("is-collapsed");

  $(buttonId).textContent = collapsed
    ? (upWhenOpen ? "▼" : "▲")
    : (upWhenOpen ? "▲" : "▼");

  localStorage.setItem(key, collapsed ? "1" : "0");
}

$("collapseTopBtn").onclick = () =>
  toggleBar(
    "workspaceTop", "collapseTopBtn",
    "amophor_top_collapsed", true
  );

$("collapseBottomBtn").onclick = () =>
  toggleBar(
    "workspaceFooter", "collapseBottomBtn",
    "amophor_bottom_collapsed", false
  );

if (localStorage.getItem("amophor_top_collapsed") === "1") {
  $("workspaceTop").classList.add("is-collapsed");
  $("collapseTopBtn").textContent = "▼";
}

if (localStorage.getItem("amophor_bottom_collapsed") === "1") {
  $("workspaceFooter").classList.add("is-collapsed");
  $("collapseBottomBtn").textContent = "▲";
}

// REDIMENSIONAMENTO LIVRE DOS PAINÉIS DO HUD
function enablePanelResize(handleId, targetId, axis, min, maxRatio, storageKey, invert = false) {
  const handle = $(handleId);
  const target = $(targetId);
  if (!handle || !target) return;

  const saved = Number(localStorage.getItem(storageKey));
  if (saved > 0) target.style[axis === "x" ? "width" : "height"] = saved + "px";

  let start = 0;
  let initial = 0;

  handle.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    start = axis === "x" ? e.clientX : e.clientY;
    initial = axis === "x" ? target.getBoundingClientRect().width : target.getBoundingClientRect().height;
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add(axis === "x" ? "resizing-horizontal" : "resizing-vertical");
  });

  handle.addEventListener("pointermove", e => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    const current = axis === "x" ? e.clientX : e.clientY;
    const delta = current - start;
    const direction = invert ? -1 : 1;
    const max = Math.max(min, (axis === "x" ? window.innerWidth : window.innerHeight) * maxRatio);
    const next = Math.min(max, Math.max(min, initial + delta * direction));
    target.style[axis === "x" ? "width" : "height"] = next + "px";
  });

  const finish = e => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    handle.releasePointerCapture(e.pointerId);
    document.body.classList.remove("resizing-horizontal", "resizing-vertical");
    const value = axis === "x" ? target.getBoundingClientRect().width : target.getBoundingClientRect().height;
    localStorage.setItem(storageKey, String(Math.round(value)));
  };
  handle.addEventListener("pointerup", finish);
  handle.addEventListener("pointercancel", finish);
}

enablePanelResize("sidebarResizeHandle", "sidebar", "x", 150, .42, "amophor_sidebar_width");

const topResizeHandle = document.createElement("div");
topResizeHandle.id = "workspaceTopResizeHandle";
topResizeHandle.className = "hud-resize-handle hud-resize-horizontal";
topResizeHandle.title = "Arraste para ajustar a altura do painel";
$("workspaceTop").append(topResizeHandle);
const bottomResizeHandle = document.createElement("div");
bottomResizeHandle.id = "workspaceBottomResizeHandle";
bottomResizeHandle.className = "hud-resize-handle hud-resize-horizontal";
bottomResizeHandle.title = "Arraste para ajustar a altura do painel";
$("workspaceFooter").prepend(bottomResizeHandle);
enablePanelResize("workspaceTopResizeHandle", "workspaceTop", "y", 0, .48, "amophor_top_height", false);
enablePanelResize("workspaceBottomResizeHandle", "workspaceFooter", "y", 38, .38, "amophor_bottom_height", true);

// MODO FOCO E BARRA TOTALMENTE OCULTA

function updateFloatingButtons() {
  const app = $("app");
  const focusing = app.classList.contains("focus-mode");
  const hidden = app.classList.contains("sidebar-hidden");

  $("focusExitBtn").classList.toggle("hidden", !focusing);
  $("reopenSidebarBtn").classList.toggle(
    "hidden", focusing || !hidden
  );
}

function setFocusMode(enabled) {
  if (enabled && !workspace()) return;
  $("app").classList.toggle("focus-mode", enabled);
  updateFloatingButtons();
}

$("focusBtn").onclick = () =>
  setFocusMode(!$("app").classList.contains("focus-mode"));

$("focusExitBtn").onclick = () => setFocusMode(false);


$("reopenSidebarBtn").onclick = () => {
  $("app").classList.remove("sidebar-hidden");
  localStorage.setItem("amophor_sidebar_hidden", "0");
  updateFloatingButtons();
};

if (localStorage.getItem("amophor_sidebar_hidden") === "1") {
  $("app").classList.add("sidebar-hidden");
}

document.addEventListener("keydown", e => {
  if (e.altKey && e.key.toLowerCase() === "f") {
    e.preventDefault();
    setFocusMode(!$("app").classList.contains("focus-mode"));
  }
});

updateFloatingButtons();

// WORKSPACE E CÂMERA

function openWorkspace(reset = false) {
  const w = workspace();
  if (!w) return openFolderView();

  showView("workspaceView");
  updateHeader();
  renderTree();

  $("workspaceLabel").textContent = w.name;
  selected = null;
  selectedIds.clear();
  connectFrom = null;
  history = [];

  setTool("select");
  renderObjects();
  redraw();
  closeMobileSidebar();

  if (reset) requestAnimationFrame(centerView);
  else updateCamera();
}

function updateCamera() {
  board.style.transform =
    `translate(${panX}px,${panY}px) scale(${zoom})`;
  $("zoomLabel").textContent =
    Math.round(zoom * 100) + "%";
}

function centerView() {
  zoom = Math.max(
    .15,
    Math.min(
      .75,
      viewport.clientWidth / 1300,
      viewport.clientHeight / 900
    )
  );

  panX = viewport.clientWidth / 2 - W * zoom / 2;
  panY = viewport.clientHeight / 2 - H * zoom / 2;
  updateCamera();
}

function setZoom(value, clientX, clientY) {
  const r = viewport.getBoundingClientRect();
  const x = (clientX ?? r.left + r.width / 2) - r.left;
  const y = (clientY ?? r.top + r.height / 2) - r.top;
  const wx = (x - panX) / zoom;
  const wy = (y - panY) / zoom;

  zoom = Math.max(.15, Math.min(2.5, value));
  panX = x - wx * zoom;
  panY = y - wy * zoom;
  updateCamera();
}

$("zoomIn").onclick = () => setZoom(zoom * 1.2);
$("zoomOut").onclick = () => setZoom(zoom / 1.2);
$("resetView").onclick = centerView;

viewport.addEventListener("wheel", e => {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    setZoom(
      zoom * (e.deltaY < 0 ? 1.1 : .9),
      e.clientX,
      e.clientY
    );
  } else {
    panX -= e.deltaX;
    panY -= e.deltaY;
    updateCamera();
  }
}, { passive: false });

function point(e) {
  const r = board.getBoundingClientRect();
  return {
    x: (e.clientX - r.left) / zoom,
    y: (e.clientY - r.top) / zoom
  };
}

function centerPoint() {
  const r = viewport.getBoundingClientRect();
  return {
    x: (r.width / 2 - panX) / zoom,
    y: (r.height / 2 - panY) / zoom
  };
}

function updateEraserCursor(position) {
  if (!eraserCursor) return;
  if (!position || tool !== "eraser") {
    eraserCursor.classList.add("hidden");
    return;
  }

  const rect = viewport.getBoundingClientRect();
  const inside = position.clientX >= rect.left &&
    position.clientX <= rect.right &&
    position.clientY >= rect.top &&
    position.clientY <= rect.bottom;
  if (!inside) {
    eraserCursor.classList.add("hidden");
    return;
  }

  const p = point(position);
  const radius = Number($("brushSize").value) * 1.8 + 4;
  Object.assign(eraserCursor.style, {
    left: p.x - radius + "px",
    top: p.y - radius + "px",
    width: radius * 2 + "px",
    height: radius * 2 + "px"
  });
  eraserCursor.classList.remove("hidden");
}

// FERRAMENTAS

function setTool(name) {
  if (name !== "connect" && connectFrom) {
    connectFrom = null;
    layer.querySelectorAll(".connect-source").forEach(el =>
      el.classList.remove("connect-source")
    );
  }

  tool = name;

  document.querySelectorAll("[data-tool]").forEach(b => {
    b.classList.toggle(
      "active",
      b.dataset.tool === name
    );
  });

  viewport.dataset.tool = name;
  updateEraserCursor(lastPointerPosition);
  const label = $("toolLabel");
  if (label) {
    label.textContent =
      name.charAt(0).toUpperCase() + name.slice(1);
  }
}

document.querySelectorAll("[data-tool]").forEach(b => {
  b.onclick = () => setTool(b.dataset.tool);
});

// HISTÓRICO

function remember() {
  const w = workspace();
  if (!w) return;

  history.push(JSON.stringify(w));

  if (history.length > 60) {
    history.shift();
  }
}

function undo() {
  const w = workspace();
  if (!w || !history.length) return;

  const previous = JSON.parse(history.pop());
  Object.assign(w, previous);

  selected = null;
  selectedIds.clear();

  save();
  renderObjects();
  redraw();
}

$("undoBtn").onclick = undo;

document.addEventListener("keydown", e => {
  if (
    (e.ctrlKey || e.metaKey) &&
    e.key.toLowerCase() === "z" &&
    !e.target.matches("input,textarea")
  ) {
    e.preventDefault();
    undo();
  }
});

// CRIAR OBJETOS

function objectPosition(w, center, width, height) {
  const index = w.objects.length;
  return {
    x: center.x - width / 2 + index % 3 * 360,
    y: center.y - height / 2 + Math.floor(index / 3) * 300
  };
}

function addObject(type) {
  const w = workspace();
  if (!w) return;

  remember();

  const p = centerPoint();

  const defaults = {
    text: {
      title: "Nova anotação",
      text: "",
      w: 320,
      h: 260,
      color: "#302a36",
      fontSize: 17,
      transparent: false,
      showTitle: true
    },
    rect: {
      w: 220,
      h: 150,
      color: "#805b91"
    },
    circle: {
      w: 180,
      h: 180,
      color: "#805b91"
    },
    line: {
      w: 220,
      h: 100,
      color: "#805b91"
    }
  };

  const selectedShape = type === "text"
    ? w.objects.find(o =>
        o.id === selected &&
        ["rect", "circle", "line"].includes(o.type)
      )
    : null;
  const width = selectedShape
    ? Math.max(160, Math.min(320, selectedShape.w - 20))
    : defaults[type].w;
  const height = selectedShape
    ? Math.max(70, Math.min(260, selectedShape.h - 20))
    : defaults[type].h;
  const position = selectedShape
    ? {
        x: selectedShape.x +
          (selectedShape.w - width) / 2,
        y: selectedShape.y +
          (selectedShape.h - height) / 2
      }
    : objectPosition(
        w,
        p,
        width,
        height
      );

  const o = {
    id: uid(),
    type,
    ...position,
    ...defaults[type],
    w: width,
    h: height
  };

  w.objects.push(o);
  selected = o.id;
  selectedIds = new Set([o.id]);

  $("shapeMenu").open = false;
  setTool("select");
  save();
  renderObjects();
}

$("addText").onclick = () => addObject("text");
$("addRect").onclick = () => addObject("rect");
$("addCircle").onclick = () => addObject("circle");
$("addLine").onclick = () => addObject("line");

// CONEXÕES

function connectClick(id) {
  const w = workspace();
  if (!w) return;

  if (!connectFrom) {
    connectFrom = id;
    renderObjects();
    return;
  }

  if (connectFrom === id) {
    connectFrom = null;
    renderObjects();
    return;
  }

  remember();

  w.connections.push({
    id: uid(),
    from: connectFrom,
    to: id
  });

  connectFrom = null;
  save();
  renderObjects();
}

function renderConnections() {
  const w = workspace();
  if (!w) return;

  lines.innerHTML = "";

  w.connections.forEach(c => {
    const a = w.objects.find(o => o.id === c.from);
    const b = w.objects.find(o => o.id === c.to);
    if (!a || !b) return;

    const x1 = a.x + a.w / 2;
    const y1 = a.y + a.h / 2;
    const x2 = b.x + b.w / 2;
    const y2 = b.y + b.h / 2;

    const svg = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "svg"
    );

    svg.classList.add("connection-line");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("width", W);
    svg.setAttribute("height", H);

    const path = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "path"
    );

    path.setAttribute(
      "d",
      `M ${x1} ${y1} L ${x2} ${y2}`
    );

    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "#a58bb6");
    path.setAttribute("stroke-width", "3");
    path.setAttribute("stroke-dasharray", "8 5");

    svg.append(path);
    lines.append(svg);
  });
}

// SELEÇÃO

function select(id, additive = false) {
  if (!additive) selectedIds.clear();

  if (selectedIds.has(id) && additive) {
    selectedIds.delete(id);
  } else {
    selectedIds.add(id);
  }

  selected = selectedIds.size === 1
    ? [...selectedIds][0]
    : null;

  renderObjects();
}

function updateSelectionBox() {
  const w = workspace();
  if (!w) return;

  const objects = w.objects.filter(
    o => selectedIds.has(o.id)
  );

  if (!objects.length) {
    selectionBox.classList.add("hidden");
    return;
  }

  groupResizeHandle.classList.toggle(
    "hidden",
    objects.length < 2
  );

  const left = Math.min(...objects.map(o => o.x));
  const top = Math.min(...objects.map(o => o.y));
  const right = Math.max(...objects.map(o => o.x + o.w));
  const bottom = Math.max(...objects.map(o => o.y + o.h));

  Object.assign(selectionBox.style, {
    left: left + "px",
    top: top + "px",
    width: right - left + "px",
    height: bottom - top + "px"
  });

  selectionBox.classList.remove("hidden");
}

// MOVER GRUPO

function beginGroupMove(e) {
  const w = workspace();
  if (!w) return;

  const p = point(e);

  const objects = w.objects.filter(
    o => selectedIds.has(o.id)
  );

  const cells = w.cells.filter(
    c => selectedIds.has(`cell:${c.id}`)
  );

  const strokes = w.strokes.filter(
    s => selectedIds.has(`stroke:${s.id}`)
  );

  if (!objects.length && !cells.length && !strokes.length) {
    return;
  }

  remember();

  gesture = {
    kind: "group-move",
    start: p,
    objects: objects.map(o => ({
      id: o.id,
      x: o.x,
      y: o.y
    })),
    cells: cells.map(c => ({
      id: c.id,
      x: c.x,
      y: c.y
    })),
    strokes: strokes.map(s => ({
      id: s.id,
      points: s.points.map(p => ({ ...p }))
    }))
  };
}

function moveGroup(e) {
  const w = workspace();
  if (!w || gesture?.kind !== "group-move") return;

  const p = point(e);
  const dx = p.x - gesture.start.x;
  const dy = p.y - gesture.start.y;

  gesture.objects.forEach(item => {
    const o = w.objects.find(o => o.id === item.id);
    if (!o) return;

    o.x = item.x + dx;
    o.y = item.y + dy;
  });

  gesture.cells.forEach(item => {
    const c = w.cells.find(c => c.id === item.id);
    if (!c) return;

    c.x = item.x + dx / CELL;
    c.y = item.y + dy / CELL;
  });

  gesture.strokes.forEach(item => {
    const s = w.strokes.find(s => s.id === item.id);
    if (!s) return;

    s.points = item.points.map(p => ({
      x: p.x + dx,
      y: p.y + dy
    }));
  });

  renderObjects();
  redraw();
}

// REDIMENSIONAMENTO DE GRUPO

function setupGroupHandle() {
  if (!groupResizeHandle) return;

  groupResizeHandle.onpointerdown = e => {
    e.stopPropagation();

    const w = workspace();
    if (!w) return;

    const objects = w.objects.filter(
      o => selectedIds.has(o.id)
    );

    if (objects.length < 2) return;

    remember();

    const left = Math.min(...objects.map(o => o.x));
    const top = Math.min(...objects.map(o => o.y));
    const right = Math.max(...objects.map(o => o.x + o.w));
    const bottom = Math.max(...objects.map(o => o.y + o.h));

    gesture = {
      kind: "group-resize",
      start: point(e),
      bounds: { left, top, right, bottom },
      objects: objects.map(o => ({
        id: o.id,
        x: o.x,
        y: o.y,
        w: o.w,
        h: o.h
      }))
    };

    groupResizeHandle.setPointerCapture(e.pointerId);
  };

  groupResizeHandle.onpointermove = e => {
    if (gesture?.kind !== "group-resize") return;

    const p = point(e);
    const b = gesture.bounds;
    const start = gesture.start;

    const scaleX = Math.max(
      .2,
      (b.right - b.left + p.x - start.x) /
      (b.right - b.left)
    );

    const scaleY = Math.max(
      .2,
      (b.bottom - b.top + p.y - start.y) /
      (b.bottom - b.top)
    );

    const w = workspace();

    gesture.objects.forEach(item => {
      const o = w.objects.find(o => o.id === item.id);
      if (!o) return;

      o.x = b.left + (item.x - b.left) * scaleX;
      o.y = b.top + (item.y - b.top) * scaleY;
      o.w = item.w * scaleX;
      o.h = item.h * scaleY;
    });

    renderObjects();
  };

  const finish = () => {
    if (gesture?.kind !== "group-resize") return;

    gesture = null;
    save();
    renderObjects();
  };

  groupResizeHandle.onpointerup = finish;
  groupResizeHandle.onpointercancel = finish;
}

// COPIAR E COLAR OBJETOS

function copySelection() {
  const w = workspace();
  if (!w) return;

  clipboard = {
    objects: w.objects.filter(o =>
      selectedIds.has(o.id)
    ).map(o => JSON.parse(JSON.stringify(o))),
    cells: w.cells.filter(c =>
      selectedIds.has(`cell:${c.id}`)
    ).map(c => JSON.parse(JSON.stringify(c))),
    strokes: w.strokes.filter(s =>
      selectedIds.has(`stroke:${s.id}`)
    ).map(s => JSON.parse(JSON.stringify(s)))
  };

  pasteOffset = 0;
}

function pasteSelection() {
  const w = workspace();
  if (!w || !clipboard) return;

  remember();

  pasteOffset += 30;
  selectedIds.clear();

  const map = new Map();

  clipboard.objects.forEach(source => {
    const o = JSON.parse(JSON.stringify(source));
    const oldId = o.id;
    o.id = uid();
    map.set(oldId, o.id);
    o.x += pasteOffset;
    o.y += pasteOffset;
    w.objects.push(o);
    selectedIds.add(o.id);
  });

  clipboard.cells.forEach(source => {
    const c = JSON.parse(JSON.stringify(source));
    c.id = uid();
    c.x += pasteOffset / CELL;
    c.y += pasteOffset / CELL;
    w.cells.push(c);
    selectedIds.add(`cell:${c.id}`);
  });

  clipboard.strokes.forEach(source => {
    const s = JSON.parse(JSON.stringify(source));
    s.id = uid();
    s.points = s.points.map(p => ({
      x: p.x + pasteOffset,
      y: p.y + pasteOffset
    }));
    w.strokes.push(s);
    selectedIds.add(`stroke:${s.id}`);
  });

  w.connections.forEach(c => {
    if (map.has(c.from) && map.has(c.to)) {
      w.connections.push({
        id: uid(),
        from: map.get(c.from),
        to: map.get(c.to)
      });
    }
  });

  selected = selectedIds.size === 1
    ? [...selectedIds][0]
    : null;

  save();
  renderObjects();
  redraw();
}

document.addEventListener("keydown", e => {
  if (
    (e.ctrlKey || e.metaKey) &&
    !e.target.matches("input,textarea")
  ) {
    const key = e.key.toLowerCase();

    if (key === "c") {
      e.preventDefault();
      copySelection();
    }

    if (key === "v") {
      e.preventDefault();
      pasteSelection();
    }

    if (key === "a") {
      if (!workspace()) return;
      e.preventDefault();
      selectedIds = new Set(
        workspace().objects.map(o => o.id)
      );
      selected = null;
      renderObjects();
    }
  }

  if (
    ["Delete", "Backspace"].includes(e.key) &&
    !e.target.matches("input,textarea")
  ) {
    deleteSelection();
  }
});

// EXCLUIR SELEÇÃO

function deleteSelection() {
  const w = workspace();
  if (!w || !selectedIds.size) return;

  remember();

  w.objects = w.objects.filter(
    o => !selectedIds.has(o.id)
  );

  w.cells = w.cells.filter(
    c => !selectedIds.has(`cell:${c.id}`)
  );

  w.strokes = w.strokes.filter(
    s => !selectedIds.has(`stroke:${s.id}`)
  );

  w.connections = w.connections.filter(
    c =>
      w.objects.some(o => o.id === c.from) &&
      w.objects.some(o => o.id === c.to)
  );

  selected = null;
  selectedIds.clear();

  save();
  renderObjects();
  redraw();
}

// RENDERIZAÇÃO DOS OBJETOS

function renderObjects() {
  const w = workspace();
  if (!w) return;

  layer.innerHTML = "";
  renderConnections();

  w.objects.forEach(o => {
    const el = document.createElement("div");

    el.className =
      "workspace-object object-" + o.type;
    if (o.type === "text") {
      el.classList.add("text-object");
      el.classList.toggle("transparent-note", !!o.transparent);
      el.classList.toggle("no-title-note", o.showTitle === false);
    }
    if (o.type === "image") el.classList.add("image-object");

    el.dataset.id = o.id;

    el.classList.toggle(
      "selected",
      selectedIds.has(o.id)
    );
    el.classList.toggle("connect-source", connectFrom === o.id);

    Object.assign(el.style, {
      left: o.x + "px",
      top: o.y + "px",
      width: o.w + "px",
      height: o.h + "px"
    });

    function updateStyle() {
      Object.assign(el.style, {
        left: o.x + "px",
        top: o.y + "px",
        width: o.w + "px",
        height: o.h + "px"
      });
    }

    // IMAGEM

    if (o.type === "image") {
      const img = document.createElement("img");
      img.src = o.src;
      img.draggable = false;
      img.alt = "Imagem do workspace";
      el.append(img);
    }

    // TEXTO

    if (o.type === "text") {
      const textColor = validColor(
        o.color,
        "#302a36"
      );

      el.style.background = o.transparent
        ? "transparent"
        : validColor(o.background, "#ffffff");

      el.style.border = o.transparent
        ? "1px dashed #aaa"
        : "1px solid #d8d2dc";

      el.style.color = textColor;

      const bar = document.createElement("div");
      bar.className = "object-titlebar";

      if (o.showTitle !== false) {
        const title = document.createElement("input");
        title.className = "note-title";
        title.value = o.title || "Anotação";
        title.onchange = () => {
          remember();
          o.title = title.value;
          save();
        };
        bar.append(title);
      }

      const controls = document.createElement("div");
      controls.className = "note-controls";

      function control(symbol, label, action) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = symbol;
        b.title = label;
        b.onpointerdown = e => {
          if (tool !== "connect") e.stopPropagation();
        };
        b.onclick = e => {
          e.stopPropagation();
          if (tool === "connect") return;
          action();
        };
        controls.append(b);
      }

      // COR DO TEXTO

      control("A", "Alterar cor do texto", () => {
        const picker = document.createElement("input");
        picker.type = "color";
        picker.value = textColor;
        picker.onchange = () => {
          remember();
          o.color = picker.value;
          save();
          renderObjects();
        };
        picker.click();
      });

      control("A−", "Diminuir tamanho da fonte", () => {
        remember();
        o.fontSize = Math.max(8, (o.fontSize || 17) - 2);
        save();
        renderObjects();
      });

      control("A+", "Aumentar tamanho da fonte", () => {
        remember();
        o.fontSize = Math.min(72, (o.fontSize || 17) + 2);
        save();
        renderObjects();
      });

      // FUNDO TRANSPARENTE

      control(
        o.transparent ? "▧" : "▨",
        "Alternar fundo transparente",
        () => {
          remember();
          o.transparent = !o.transparent;
          save();
          renderObjects();
        }
      );

      // MOSTRAR OU OCULTAR TÍTULO

      control(
        o.showTitle === false ? "T" : "T̸",
        o.showTitle === false ? "Mostrar título" : "Ocultar título",
        () => {
          remember();
          o.showTitle = o.showTitle === false;
          save();
          renderObjects();
        }
      );

      // MINIMIZAR

      control(
        o.minimized ? "□" : "−",
        o.minimized ? "Expandir" : "Minimizar",
        () => {
          remember();
          o.minimized = !o.minimized;

          if (o.minimized) {
            o.expandedHeight = o.h;
            o.h = 100;
          } else {
            o.h = o.expandedHeight || 260;
          }

          save();
          renderObjects();
        }
      );

      bar.append(controls);
      el.append(bar);

      if (o.minimized) {
        const preview = document.createElement("div");
        preview.className = "text-preview";

        preview.textContent =
          o.text || "Anotação minimizada";

        preview.style.fontSize =
          Math.max(10, (o.fontSize || 17) - 2) + "px";

        preview.ondblclick = () => {
          remember();
          o.minimized = false;
          o.h = o.expandedHeight || 260;
          save();
          renderObjects();
        };

        el.append(preview);
      } else {
        const textarea = document.createElement("textarea");

        textarea.className = "text-body";
        textarea.placeholder = "Escreva suas ideias...";
        textarea.value = o.text || "";
        textarea.style.fontSize =
          (o.fontSize || 17) + "px";
        textarea.style.color = textColor;

        let textHistoryTimer = null;
        let textHistorySaved = false;
        textarea.oninput = () => {
          if (!textHistorySaved) {
            remember();
            textHistorySaved = true;
          }
          clearTimeout(textHistoryTimer);
          o.text = textarea.value;
          save();
          textHistoryTimer = setTimeout(() => {
            textHistorySaved = false;
          }, 700);
        };

        el.append(textarea);
      }
    }

    // FORMAS GEOMÉTRICAS

    if (["rect", "circle", "line"].includes(o.type)) {
      const svg = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "svg"
      );

      svg.setAttribute("viewBox", "0 0 100 100");
      svg.setAttribute("preserveAspectRatio", "none");
      svg.classList.add("shape-visual");

      const color = validColor(o.color);

      if (o.type === "rect") {
        svg.innerHTML = `
          <rect x="3" y="3" width="94" height="94"
            fill="none" stroke="${color}"
            stroke-width="3"/>
        `;
      } else if (o.type === "circle") {
        svg.innerHTML = `
          <ellipse cx="50" cy="50" rx="47" ry="47"
            fill="none" stroke="${color}"
            stroke-width="3"/>
        `;
      } else {
        svg.innerHTML = `
          <line x1="3" y1="97" x2="97" y2="3"
            stroke="${color}" stroke-width="3"/>
        `;
      }

      el.append(svg);
    }

    // ARRASTAR

    el.onpointerdown = e => {
      if (e.button !== 0) return;

      if (tool === "eyedropper") {
        e.stopPropagation();
        setPickedColor(o.color || $("colorPicker").value);
        return;
      }

      if (tool === "connect") {
        e.stopPropagation();
        e.preventDefault();
        connectClick(o.id);
        return;
      }

      if (!["select", "lasso"].includes(tool)) return;

      if (e.target.closest("textarea,input")) {
        e.stopPropagation();
        if (
          tool === "select" &&
          (!selectedIds.has(o.id) || selectedIds.size > 1)
        ) {
          selectedIds = new Set([o.id]);
          selected = o.id;
          renderObjects();
        }
        return;
      }

      if (e.target.closest("button,.resize-handle")) return;

      e.stopPropagation();

      if (e.shiftKey) {
        select(o.id, true);
        return;
      }

      if (
        selectedIds.size > 1 &&
        selectedIds.has(o.id)
      ) {
        beginGroupMove(e);
        el.setPointerCapture(e.pointerId);
        return;
      }

      remember();

      selectedIds = new Set([o.id]);
      selected = o.id;
      renderSelectionOnly();

      const p = point(e);

      gesture = {
        kind: "move",
        id: o.id,
        dx: p.x - o.x,
        dy: p.y - o.y
      };

      el.setPointerCapture(e.pointerId);
    };

    el.onpointermove = e => {
      if (gesture?.kind === "group-move") {
        moveGroup(e);
        return;
      }

      if (
        gesture?.kind !== "move" ||
        gesture.id !== o.id
      ) return;

      const p = point(e);

      o.x = p.x - gesture.dx;
      o.y = p.y - gesture.dy;

      updateStyle();
      renderConnections();
    };

    function finishMove() {
      if (gesture?.kind === "group-move") {
        gesture = null;
        save();
        renderObjects();
        return;
      }

      if (
        gesture?.kind === "move" &&
        gesture.id === o.id
      ) {
        gesture = null;
        save();
        renderObjects();
      }
    }

    el.onpointerup = finishMove;
    el.onpointercancel = finishMove;

    // REDIMENSIONAR

        if (selected === o.id && tool === "select") {
      const handle = document.createElement("div");
      handle.className = "resize-handle";

      handle.onpointerdown = function(e) {
        e.stopPropagation();
        remember();

        gesture = {
          kind: "resize",
          id: o.id
        };

        handle.setPointerCapture(e.pointerId);
      };

      handle.onpointermove = function(e) {
        if (!gesture || gesture.kind !== "resize" || gesture.id !== o.id) {
          return;
        }

        const p = point(e);

        o.w = Math.max(80, p.x - o.x);
        o.h = Math.max(55, p.y - o.y);

        updateStyle();
        renderConnections();
      };

      function finishResize() {
        if (gesture && gesture.kind === "resize" && gesture.id === o.id) {
          gesture = null;
          save();
          renderObjects();
        }
      }

      handle.onpointerup = finishResize;
      handle.onpointercancel = finishResize;

      el.append(handle);
    }

    layer.append(el);
  });

  updateSelectionBox();
}

$("colorPicker").onchange = e => {
  const o = workspace()?.objects.find(
    x => x.id === selected
  );

  if (!o) return;

  remember();
  o.color = e.target.value;
  save();
  renderObjects();
};

$("brushSize").oninput = () =>
  updateEraserCursor(lastPointerPosition);

// IMAGENS

function readImage(file, max = 1500) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith("image/")) {
      reject(new Error("Arquivo inválido"));
      return;
    }

    const reader = new FileReader();
    reader.onerror = reject;

    reader.onload = () => {
      const img = new Image();
      img.onerror = reject;

      img.onload = () => {
        const scale = Math.min(
          1,
          max / Math.max(img.width, img.height)
        );

        const c = document.createElement("canvas");

        c.width = Math.max(
          1,
          Math.round(img.width * scale)
        );

        c.height = Math.max(
          1,
          Math.round(img.height * scale)
        );

        c.getContext("2d").drawImage(
          img, 0, 0, c.width, c.height
        );

        resolve(c.toDataURL("image/jpeg", .8));
      };

      img.src = reader.result;
    };

    reader.readAsDataURL(file);
  });
}

$("addImage").onclick = () => $("imageInput").click();

$("imageInput").onchange = async e => {
  const file = e.target.files[0];
  const target = currentId;

  if (!file || !workspace()) return;

  try {
    const src = await readImage(file);
    const img = new Image();

    img.onload = () => {
      if (currentId !== target || !workspace()) return;

      remember();

      const p = centerPoint();
      const scale = Math.min(
        1,
        400 / img.width,
        300 / img.height
      );

      const o = {
        id: uid(),
        type: "image",
        src,
        ...objectPosition(
          workspace(),
          p,
          img.width * scale,
          img.height * scale
        ),
        w: img.width * scale,
        h: img.height * scale
      };

      workspace().objects.push(o);
      selected = o.id;
      selectedIds = new Set([o.id]);
      setTool("select");
      save();
      renderObjects();
    };

    img.src = src;
  } catch {
    alert("Erro ao importar imagem.");
  }

  e.target.value = "";
};

// DESENHO LIVRE E PIXELS

let marquee = null;

function redraw() {
  ctx.clearRect(0, 0, W, H);

  const w = workspace();
  if (!w) return;

  // Pixels pintados
  for (const cell of w.cells) {
    ctx.fillStyle = validColor(cell.color);
    ctx.fillRect(
      cell.x * CELL,
      cell.y * CELL,
      CELL,
      CELL
    );

    if (selectedIds.has(`cell:${cell.id}`)) {
      ctx.strokeStyle = "#91b49a";
      ctx.lineWidth = 3 / zoom;
      ctx.setLineDash([6 / zoom, 4 / zoom]);
      ctx.strokeRect(
        cell.x * CELL + 1,
        cell.y * CELL + 1,
        CELL - 2,
        CELL - 2
      );
      ctx.setLineDash([]);
    }
  }

  // Desenhos livres
  const strokes = [
    ...w.strokes,
    ...(stroke ? [stroke] : [])
  ];

  for (const s of strokes) {
    if (!s.points?.length) continue;

    const isSelected = selectedIds.has(`stroke:${s.id}`);
    if (isSelected) {
      ctx.strokeStyle = "#91b49a";
      ctx.lineWidth = (s.size || 4) + 7 / zoom;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (let i = 1; i < s.points.length; i++) {
        ctx.lineTo(s.points[i].x, s.points[i].y);
      }
      if (s.points.length === 1) {
        ctx.arc(
          s.points[0].x,
          s.points[0].y,
          ((s.size || 4) + 7 / zoom) / 2,
          0,
          Math.PI * 2
        );
      }
      ctx.stroke();
    }

    ctx.strokeStyle = s.color || "#805b91";
    ctx.fillStyle = s.color || "#805b91";
    ctx.lineWidth = s.size || 4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    ctx.beginPath();

    if (s.points.length === 1) {
      const p = s.points[0];

      ctx.arc(
        p.x,
        p.y,
        (s.size || 4) / 2,
        0,
        Math.PI * 2
      );

      ctx.fill();
    } else {
      ctx.moveTo(
        s.points[0].x,
        s.points[0].y
      );

      for (let i = 1; i < s.points.length; i++) {
        ctx.lineTo(
          s.points[i].x,
          s.points[i].y
        );
      }

      ctx.stroke();
    }
  }
}

function paintCell(p) {
  const w = workspace();
  if (!w) return;

  const x = Math.floor(p.x / CELL);
  const y = Math.floor(p.y / CELL);

  if (
    x < 0 ||
    y < 0 ||
    x >= W / CELL ||
    y >= H / CELL
  ) return;

  const color = $("colorPicker").value;

  const existing = w.cells.find(
    c => c.x === x && c.y === y
  );

  if (existing) {
    if (existing.color === color) return;
    existing.color = color;
  } else {
    w.cells.push({ id: uid(), x, y, color });
  }

  redraw();
  save();
}

// BORRACHA DE PARTES DO TRAÇO

function distance(a, b) {
  return Math.hypot(
    a.x - b.x,
    a.y - b.y
  );
}

function distanceToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;

  if (!len2) return distance(p, a);

  const t = Math.max(
    0,
    Math.min(
      1,
      (
        (p.x - a.x) * dx +
        (p.y - a.y) * dy
      ) / len2
    )
  );

  return distance(p, {
    x: a.x + dx * t,
    y: a.y + dy * t
  });
}

/*
  Divide o desenho em pequenos trechos.
  Os pontos sob a borracha são removidos.
  O restante continua visível.
*/

function eraseStrokePart(s, center, radius) {
  const points = s.points || [];
  if (!points.length) return [s];

  const samples = [];

  if (points.length === 1) {
    samples.push(points[0]);
  } else {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const length = distance(a, b);

      const steps = Math.max(
        1,
        Math.ceil(length / 3)
      );

      for (let j = 0; j < steps; j++) {
        const t = j / steps;

        samples.push({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t
        });
      }
    }

    samples.push(points[points.length - 1]);
  }

  const remaining = [];
  let part = [];
  let touched = false;

  const limit = radius + (s.size || 4) / 2;

  function finishPart() {
    if (!part.length) return;

    remaining.push({
      id: uid(),
      color: s.color,
      size: s.size,
      points: part
    });

    part = [];
  }

  for (const p of samples) {
    if (distance(p, center) <= limit) {
      touched = true;
      finishPart();
    } else {
      part.push(p);
    }
  }

  finishPart();

  return touched ? remaining : [s];
}

function eraseAt(p) {
  const w = workspace();
  if (!w) return;

  const radius =
    Number($("brushSize").value) * 1.8 + 4;

  // Apagar células atingidas
  w.cells = w.cells.filter(c => {
    const left = c.x * CELL;
    const top = c.y * CELL;

    const closestX = Math.max(
      left,
      Math.min(p.x, left + CELL)
    );

    const closestY = Math.max(
      top,
      Math.min(p.y, top + CELL)
    );

    return Math.hypot(
      p.x - closestX,
      p.y - closestY
    ) > radius;
  });

  // Apagar partes dos traços
  w.strokes = w.strokes.flatMap(
    s => eraseStrokePart(s, p, radius)
  );

  redraw();
  save();
}

// INTERPOLAÇÃO DO PINCEL

function interpolate(a, b, spacing, callback) {
  const length = distance(a, b);

  const steps = Math.max(
    1,
    Math.ceil(length / spacing)
  );

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;

    callback({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t
    });
  }
}

// EVENTOS DO CANVAS

canvas.onpointerdown = e => {
  if (!workspace() || e.button !== 0) return;

  if (tool === "eyedropper") {
    const color = sampleColorAt(point(e));
    if (color) setPickedColor(color);
    return;
  }

  if (["select", "lasso"].includes(tool)) {
    const p = point(e);
    const hit = hitDrawnElement(p);
    if (!hit) return;

    e.stopPropagation();
    if (e.shiftKey) {
      select(hit.id, true);
      return;
    }

    if (!selectedIds.has(hit.id) || selectedIds.size < 2) {
      selectedIds = new Set([hit.id]);
      selected = hit.id;
      redraw();
    }

    beginGroupMove(e);
    canvas.setPointerCapture(e.pointerId);
    return;
  }

  if (!["pen", "eraser", "grid"].includes(tool)) return;

  remember();

  painting = true;
  lastPaintPoint = point(e);

  canvas.setPointerCapture(e.pointerId);

  if (tool === "pen") {
    stroke = {
      id: uid(),
      color: $("colorPicker").value,
      size: Number($("brushSize").value),
      points: [lastPaintPoint]
    };

    redraw();
  } else if (tool === "eraser") {
    eraseAt(lastPaintPoint);
  } else if (tool === "grid") {
    paintCell(lastPaintPoint);
  }
};

canvas.onpointermove = e => {
  if (gesture?.kind === "group-move") {
    moveGroup(e);
    return;
  }

  if (!painting || !lastPaintPoint) return;

  const next = point(e);
  const previous = lastPaintPoint;

  if (tool === "pen" && stroke) {
    stroke.points.push(next);
    redraw();
  } else if (tool === "eraser") {
    interpolate(
      previous,
      next,
      6,
      eraseAt
    );
  } else if (tool === "grid") {
    interpolate(
      previous,
      next,
      CELL / 4,
      paintCell
    );
  }

  lastPaintPoint = next;
};

function finishDrawing() {
  if (!painting) return;

  if (stroke && workspace()) {
    workspace().strokes.push(stroke);
    stroke = null;
  }

  painting = false;
  lastPaintPoint = null;

  save();
  redraw();
}

function hitDrawnElement(p) {
  const w = workspace();
  if (!w) return null;

  for (let i = w.strokes.length - 1; i >= 0; i--) {
    const s = w.strokes[i];
    const radius = (s.size || 4) / 2 + 8 / zoom;
    const points = s.points || [];
    const hit = points.length === 1
      ? distance(p, points[0]) <= radius
      : points.slice(1).some((next, index) =>
          distanceToSegment(p, points[index], next) <= radius
        );
    if (hit) return { type: "stroke", id: `stroke:${s.id}` };
  }

  for (let i = w.cells.length - 1; i >= 0; i--) {
    const cell = w.cells[i];
    if (
      p.x >= cell.x * CELL && p.x <= (cell.x + 1) * CELL &&
      p.y >= cell.y * CELL && p.y <= (cell.y + 1) * CELL
    ) return { type: "cell", id: `cell:${cell.id}` };
  }

  return null;
}

function sampleColorAt(p) {
  const w = workspace();
  const hit = hitDrawnElement(p);

  if (hit?.type === "cell") {
    return w.cells.find(c => `cell:${c.id}` === hit.id)?.color;
  }

  if (hit?.type === "stroke") {
    return w.strokes.find(s => `stroke:${s.id}` === hit.id)?.color;
  }

  const object = [...w.objects].reverse().find(o =>
    p.x >= o.x && p.x <= o.x + o.w &&
    p.y >= o.y && p.y <= o.y + o.h
  );
  if (object?.color) return object.color;

  const rgb = getComputedStyle(board).backgroundColor.match(/\d+/g);
  return rgb?.length >= 3
    ? "#" + rgb.slice(0, 3).map(value =>
        Number(value).toString(16).padStart(2, "0")
      ).join("")
    : null;
}

function setPickedColor(color) {
  $("colorPicker").value = validColor(color, $("colorPicker").value);
  setTool("select");
}

function finishCanvasGesture() {
  finishDrawing();
  if (gesture?.kind === "group-move") {
    gesture = null;
    save();
    redraw();
    renderObjects();
  }
}

canvas.onpointerup = finishCanvasGesture;
canvas.onpointercancel = finishCanvasGesture;

// MOVER O QUADRO E SELECIONAR POR ÁREA

viewport.onpointerdown = e => {
  if (
    e.target.closest(
      ".workspace-object,.connection-line"
    ) ||
    ["pen", "eraser", "grid"].includes(tool)
  ) return;

  if (tool === "connect") {
    connectFrom = null;
    renderObjects();
    return;
  }

  if (
    tool === "lasso" ||
    (tool === "select" && e.shiftKey)
  ) {
    const start = point(e);

    if (!e.shiftKey) {
      selectedIds.clear();
    }

    selected = null;

    marquee = {
      start,
      end: start
    };

    updateMarquee();

    gesture = {
      kind: "marquee"
    };

    viewport.setPointerCapture(e.pointerId);
    return;
  }

  if (tool === "select") {
    selected = null;
    selectedIds.clear();
    renderObjects();
  }

  gesture = {
    kind: "pan",
    x: e.clientX,
    y: e.clientY,
    startX: panX,
    startY: panY
  };

  viewport.setPointerCapture(e.pointerId);
};

viewport.onpointermove = e => {
  lastPointerPosition = {
    clientX: e.clientX,
    clientY: e.clientY
  };
  updateEraserCursor(lastPointerPosition);

  if (
    gesture?.kind === "marquee" &&
    marquee
  ) {
    marquee.end = point(e);
    updateMarquee();
    return;
  }

  if (gesture?.kind !== "pan") return;

  panX =
    gesture.startX +
    e.clientX -
    gesture.x;

  panY =
    gesture.startY +
    e.clientY -
    gesture.y;

  updateCamera();
};

viewport.onpointerleave = () => {
  lastPointerPosition = null;
  updateEraserCursor(null);
};

function finishPan() {
  if (
    gesture?.kind === "marquee" &&
    marquee
  ) {
    const a = marquee.start;
    const b = marquee.end;

    const left = Math.min(a.x, b.x);
    const right = Math.max(a.x, b.x);
    const top = Math.min(a.y, b.y);
    const bottom = Math.max(a.y, b.y);

    for (const o of workspace()?.objects || []) {
      const intersects =
        o.x < right &&
        o.x + o.w > left &&
        o.y < bottom &&
        o.y + o.h > top;

      if (intersects) {
        selectedIds.add(o.id);
      }
    }

    for (const cell of workspace()?.cells || []) {
      const x = cell.x * CELL;
      const y = cell.y * CELL;
      if (x < right && x + CELL > left && y < bottom && y + CELL > top) {
        selectedIds.add(`cell:${cell.id}`);
      }
    }

    for (const s of workspace()?.strokes || []) {
      const bounds = strokeBounds(s);
      if (bounds && bounds.x < right && bounds.x + bounds.w > left &&
          bounds.y < bottom && bounds.y + bounds.h > top) {
        selectedIds.add(`stroke:${s.id}`);
      }
    }

    selected = selectedIds.size === 1
      ? [...selectedIds][0]
      : null;

    marquee = null;

    $("marqueeBox").classList.add("hidden");

    gesture = null;
    renderObjects();
    redraw();
    return;
  }

  if (gesture?.kind === "pan") {
    gesture = null;
  }
}

function updateMarquee() {
  const el = $("marqueeBox");
  if (!el || !marquee) return;

  const a = marquee.start;
  const b = marquee.end;

  el.classList.remove("hidden");

  Object.assign(el.style, {
    left: Math.min(a.x, b.x) + "px",
    top: Math.min(a.y, b.y) + "px",
    width: Math.abs(a.x - b.x) + "px",
    height: Math.abs(a.y - b.y) + "px"
  });
}

function strokeBounds(s) {
  if (!s.points?.length) return null;
  const pad = (s.size || 4) / 2;
  const xs = s.points.map(p => p.x);
  const ys = s.points.map(p => p.y);
  const x = Math.min(...xs) - pad;
  const y = Math.min(...ys) - pad;
  return {
    x,
    y,
    w: Math.max(1, Math.max(...xs) - Math.min(...xs) + pad * 2),
    h: Math.max(1, Math.max(...ys) - Math.min(...ys) + pad * 2)
  };
}

function renderSelectionOnly() {
  for (const el of layer.children) {
    el.classList.toggle(
      "selected",
      selectedIds.has(el.dataset.id)
    );
  }

  updateSelectionBox();
  renderConnections();
  redraw();
}

viewport.onpointerup = finishPan;
viewport.onpointercancel = finishPan;

// TEMA

function setTheme(theme) {
  document.body.dataset.theme = theme;

  $("themeBtn").innerHTML =
    theme === "dark"
      ? '☀ <span class="nav-label">Tema claro</span>'
      : '☾ <span class="nav-label">Tema escuro</span>';

  localStorage.setItem(
    "amophor_theme",
    theme
  );
}

$("themeBtn").onclick = () => {
  setTheme(
    document.body.dataset.theme === "dark"
      ? "light"
      : "dark"
  );
};

// INICIALIZAÇÃO

setTheme(
  localStorage.getItem("amophor_theme") || "dark"
);

setTool("select");
home();
setupGroupHandle();