'use strict';
const fs = require('fs');
const path = require('path');

const SIMPLE = [
  ['src/shared', ['ReplicatedStorage', 'Shared']],
  ['src/client-mod', ['ReplicatedStorage', 'Client', 'Modules']],
  ['src/server-mod', ['ServerScriptService', 'Modules']],
];
const SIDES = {
  Client: ['ReplicatedStorage', 'Client', 'Systems'],
  Server: ['ServerScriptService', 'Systems'],
};
const ALIASES = { '@shared': 'src/shared', '@client': 'src/client-mod', '@server': 'src/server-mod', '@systems': 'src/Systems' };
const LUA = /\.luau?$/;

const posix = (p) => p.split(path.sep).join('/');
const isDir = (p) => fs.existsSync(p) && fs.statSync(p).isDirectory();

function walk(root, rel = 'src', out = []) {
  const abs = path.join(root, rel);
  if (!isDir(abs)) return out;
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const child = `${rel}/${e.name}`;
    if (e.isDirectory()) walk(root, child, out);
    else if (LUA.test(e.name)) out.push(child);
  }
  return out;
}

function systems(root) {
  const dir = path.join(root, 'src/Systems');
  if (!isDir(dir)) return [];
  return fs.readdirSync(dir).filter((n) => isDir(path.join(dir, n))).sort();
}

/** Finds the init.luau files in Systems/<X>/Client|Server that need renaming. */
function initRenames(root) {
  const renames = [], conflicts = [];
  for (const name of systems(root)) {
    for (const side of Object.keys(SIDES)) {
      for (const ext of ['luau', 'lua']) {
        const from = `src/Systems/${name}/${side}/init.${ext}`;
        const to = `src/Systems/${name}/${side}/init.${side.toLowerCase()}.${ext}`;
        if (!fs.existsSync(path.join(root, from))) continue;
        (fs.existsSync(path.join(root, to)) ? conflicts : renames).push([from, to]);
      }
    }
  }
  return { renames, conflicts };
}

function folder(node, key) {
  if (!node[key]) node[key] = { $className: 'Folder' };
  return node[key];
}

/** Builds the project tree. Other entries in default.project.json are preserved. */
function buildProject(root, existing) {
  const p = existing ? JSON.parse(JSON.stringify(existing)) : { name: path.basename(root) };
  p.emitLegacyScripts = false;
  p.tree = p.tree || { $className: 'DataModel' };
  const rs = (p.tree.ReplicatedStorage = p.tree.ReplicatedStorage || { $className: 'ReplicatedStorage' });
  const sss = (p.tree.ServerScriptService = p.tree.ServerScriptService || { $className: 'ServerScriptService' });
  // rebuild the managed nodes
  delete rs.Shared;
  if (rs.Client) { delete rs.Client.Systems; delete rs.Client.Modules; }
  delete sss.Systems;
  delete sss.Modules;

  const place = (parts, source) => {
    let node = p.tree[parts[0]];
    for (const part of parts.slice(1, -1)) node = folder(node, part);
    node[parts[parts.length - 1]] = { $path: source };
  };
  for (const [dir, parts] of SIMPLE) if (isDir(path.join(root, dir))) place(parts, dir);
  for (const name of systems(root)) {
    for (const [side, parts] of Object.entries(SIDES)) {
      const dir = `src/Systems/${name}/${side}`;
      if (isDir(path.join(root, dir))) place([...parts, name], dir);
    }
  }
  return p;
}

/** Relative file path -> DataModel path, or null. */
function instanceOf(file) {
  let base, rest;
  const sys = file.match(/^src\/Systems\/([^/]+)\/(Client|Server)\/(.+)$/);
  if (sys) { base = [...SIDES[sys[2]], sys[1]]; rest = sys[3]; }
  else {
    const hit = SIMPLE.find(([dir]) => file.startsWith(dir + '/'));
    if (!hit) return null;
    base = hit[1]; rest = file.slice(hit[0].length + 1);
  }
  const parts = rest.split('/');
  const last = parts.pop().replace(LUA, '').replace(/\.(client|server)$/, '');
  if (last !== 'init') parts.push(last);
  return [...base, ...parts];
}

function index(files) {
  const map = new Map();
  for (const f of files) {
    const inst = instanceOf(f);
    if (inst) map.set(inst.join('/'), f);
  }
  return map;
}

/** Replaces comments with spaces so that positions stay the same. */
function mask(src) {
  return src.replace(/--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
    (m) => (m.startsWith('--') ? m.replace(/[^\n]/g, ' ') : m));
}

function findRequires(code) {
  const out = [], re = /(?<![\w.:])require\s*\(/g;
  let m;
  while ((m = re.exec(code))) {
    let depth = 1, i = re.lastIndex;
    for (; i < code.length && depth; i++) depth += code[i] === '(' ? 1 : code[i] === ')' ? -1 : 0;
    if (!depth) out.push({ start: re.lastIndex, end: i - 1, arg: code.slice(re.lastIndex, i - 1).trim() });
  }
  return out;
}

function variables(code) {
  const vars = new Map();
  const re = /^[ \t]*local[ \t]+(\w+)[ \t]*=[ \t]*((?:game|script|\w+)(?:[.:][^\n;]*)?)[ \t]*;?[ \t]*$/gm;
  let m;
  while ((m = re.exec(code))) vars.set(m[1], { expr: m[2].trim(), pos: m.index });
  return vars;
}

/** Resolves game/script chains to a DataModel path. */
function resolveChain(expr, self, vars, depth = 0) {
  const head = expr.match(/^\w+/);
  if (!head || depth > 10) return null;
  let cur;
  if (head[0] === 'game') cur = [];
  else if (head[0] === 'script') cur = [...self];
  else if (vars.has(head[0])) cur = resolveChain(vars.get(head[0]).expr, self, vars, depth + 1);
  if (!cur) return null;
  let rest = expr.slice(head[0].length);
  const step = /^\s*(?:\.\s*(\w+)|\[\s*["']([^"']+)["']\s*\]|:\s*(?:GetService|WaitForChild|FindFirstChild)\s*\(\s*["']([^"']+)["'][^)]*\))/;
  while (rest.trim()) {
    const s = rest.match(step);
    if (!s) return null;
    const name = s[1] || s[2] || s[3];
    if (name === 'Parent') cur.pop(); else cur.push(name);
    rest = rest.slice(s[0].length);
  }
  return cur;
}

/** require("...") -> file on disk (file system rules and shortcuts). */
function resolveString(spec, file, files) {
  const isInit = /^init(\.client|\.server)?\.luau?$/.test(path.posix.basename(file));
  const own = path.posix.dirname(file);
  const [first, ...tail] = spec.split('/');
  let target;
  if (first === '@self') target = path.posix.join(own, ...tail);
  else if (ALIASES[first]) target = path.posix.join(ALIASES[first], ...tail);
  else if (first === '.' || first === '..') target = path.posix.join(isInit ? path.posix.dirname(own) : own, spec);
  else return null;
  const candidates = [target, `${target}.luau`, `${target}.lua`, `${target}/init.luau`, `${target}/init.lua`];
  return candidates.find((c) => LUA.test(c) && files.has(c)) || null;
}

const ident = (n) => (/^[A-Za-z_]\w*$/.test(n) ? `.${n}` : `["${n}"]`);
const inside = (a, b) => b.length >= a.length && a.every((x, i) => b[i] === x);

/** Resolves a string require like Roblox does at runtime (instance based). */
function resolveInstanceString(spec, self) {
  const parts = spec.split('/');
  let cur;
  if (parts[0] === '@self') { cur = [...self]; parts.shift(); }
  else if (parts[0] === '@game') { cur = []; parts.shift(); }
  else if (parts[0] === '.' || parts[0] === '..') cur = self.slice(0, -1);
  else return null; // unknown or custom alias
  for (const part of parts) {
    if (part === '..') cur.pop();
    else if (part && part !== '.') cur.push(part);
  }
  return cur;
}

/** Relative path inside the same top-level service, "@game/..." across services. */
function stringPath(self, to) {
  if (inside(self, to) && to.length > self.length) return ['@self', ...to.slice(self.length)].join('/');
  if (self[0] !== to[0]) return ['@game', ...to].join('/');
  const base = self.slice(0, -1);
  let common = 0;
  while (common < base.length && base[common] === to[common]) common++;
  common = Math.min(common, to.length - 1);
  const ups = base.length - common;
  return (ups ? '../'.repeat(ups) : './') + to.slice(common).join('/');
}

/** Instance expression, only used to repair existing instance requires after a move. */
function expression(self, to, vars, pos, wait) {
  const rootLen = self[1] === 'Client' && self[2] === 'Systems' ? 4 : self[1] === 'Systems' ? 3 : 0;
  if (rootLen && inside(self.slice(0, rootLen), to)) {
    let common = 0;
    while (common < self.length && self[common] === to[common]) common++;
    return 'script' + '.Parent'.repeat(self.length - common) + to.slice(common).map(ident).join('');
  }
  const [service, ...rest] = to;
  const known = [...vars].find(([, v]) => v.pos < pos &&
    new RegExp(`^game(:GetService\\(\\s*["']${service}["']\\s*\\)|\\.${service})$`).test(v.expr));
  const head = known ? known[0] : `game:GetService("${service}")`;
  return head + rest.map((n) => (wait ? `:WaitForChild("${n}")` : ident(n))).join('');
}

const MANAGED = [...SIMPLE.map(([, parts]) => parts), ...Object.values(SIDES)];

/**
 * Fixes the requires of one file. Valid string requires are never touched.
 * moved: Map newPath -> oldPath (empty if nothing was moved)
 */
function rewrite(src, file, files, { moved = new Map() } = {}) {
  const warnings = [];
  const oldOf = (f) => moved.get(f) || f;
  const self = instanceOf(file);
  if (!self) return { text: src, warnings };
  const oldSelf = instanceOf(oldOf(file)) || self;
  const oldFiles = new Set(files.map(oldOf));
  const oldIndex = index([...oldFiles]);
  const newOf = new Map(files.map((f) => [oldOf(f), f]));
  const code = mask(src);
  const vars = variables(code);
  let text = src;

  for (const r of findRequires(code).reverse()) {
    const str = r.arg.match(/^(["'])([^"']+)\1$/);
    let hit;
    if (str) {
      const inst = resolveInstanceString(str[2], oldSelf);
      hit = inst && oldIndex.get(inst.join('/'));
      // not valid in Roblox: try custom shortcuts and file system paths
      if (!hit) hit = resolveString(str[2], oldOf(file), oldFiles);
      // init files: also accept paths counted from the folder of the file
      if (!hit && /^\.\.?\//.test(str[2])) {
        const plain = path.posix.join(path.posix.dirname(oldOf(file)), str[2]);
        hit = [plain, `${plain}.luau`, `${plain}.lua`].find((c) => oldFiles.has(c));
      }
      if (!hit) {
        if (inst && MANAGED.some((m) => inside(m, inst))) warnings.push(`Not found: ${str[2]}`);
        continue;
      }
    } else {
      if (!moved.size) continue;
      const inst = resolveChain(r.arg, oldSelf, vars);
      hit = inst && oldIndex.get(inst.join('/'));
      if (!hit) continue;
    }
    const target = newOf.get(hit);
    const to = instanceOf(target);
    if (!to) { warnings.push(`Target is outside of the mapping: ${target}`); continue; }
    if (/\.(client|server)\.luau?$/.test(target)) { warnings.push(`Scripts cannot be required: ${target}`); continue; }
    if (to[0] === 'ServerScriptService' && self[0] !== 'ServerScriptService') {
      warnings.push(`Client/shared code cannot require a server module: ${target}`); continue;
    }
    // still points to the right module: keep it exactly as written
    const now = str ? resolveInstanceString(str[2], self) : resolveChain(r.arg, self, vars);
    if (now && now.join('/') === to.join('/')) continue;

    let next;
    if (str) {
      const path_ = str[2].startsWith('@game/') ? ['@game', ...to].join('/') : stringPath(self, to);
      next = str[1] + path_ + str[1];
    } else {
      next = expression(self, to, vars, r.start, /WaitForChild/.test(r.arg));
    }
    text = text.slice(0, r.start) + next + text.slice(r.end);
  }
  return { text, warnings };
}

module.exports = { walk, systems, initRenames, buildProject, instanceOf, rewrite };
