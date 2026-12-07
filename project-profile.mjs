// "Fill from project": reads a project's own engine files to suggest profile fields. Read-only, and it
// never walks into content or cache folders, so it stays quick on very large game projects.
import fs from 'node:fs/promises';
import path from 'node:path';
import {skippedFolders} from './snapshots.mjs';

const deepSkip = new Set([...skippedFolders, 'Content', 'Saved', 'Intermediate', 'DerivedDataCache', 'Binaries', 'Build', 'Plugins',
  'Library', 'Temp', 'Logs', 'Assets', 'Packages', 'addons', 'assets', 'art', 'audio']);
const posix = file => file.split(path.sep).join('/');

// Breadth-first, at most `depth` levels and `budget` folders, for the first folder holding one of the markers.
async function find(root, test, {depth = 3, budget = 400} = {}) {
  let level = [root];
  for (let d = 0; d <= depth && level.length; d++) {
    const next = [];
    for (const dir of level) {
      if (--budget < 0) return null;
      let entries;
      try { entries = await fs.readdir(dir, {withFileTypes: true}); } catch { continue; }
      const hit = test(entries, dir);
      if (hit) return hit;
      for (const e of entries) if (e.isDirectory() && !deepSkip.has(e.name) && !e.name.startsWith('.')) next.push(path.join(dir, e.name));
    }
    level = next;
  }
  return null;
}

async function countCode(dir, pattern, limit = 5000) {
  let count = 0;
  async function walk(d) {
    if (count >= limit) return;
    let entries;
    try { entries = await fs.readdir(d, {withFileTypes: true}); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) await walk(path.join(d, e.name));
      else if (pattern.test(e.name) && ++count >= limit) return;
    }
  }
  await walk(dir);
  return count;
}

async function unreal(root, dir, file) {
  const full = path.join(dir, file);
  let project;
  try { project = JSON.parse((await fs.readFile(full, 'utf8')).replace(/^﻿/, '')); } catch { project = {}; }
  const version = String(project.EngineAssociation || '').trim();
  const modules = Array.isArray(project.Modules) ? project.Modules.length : 0;
  const code = await countCode(path.join(dir, 'Source'), /\.(cpp|h|hpp|cs)$/i);
  const plugins = (Array.isArray(project.Plugins) ? project.Plugins : []).filter(p => p && p.Enabled !== false && p.Name).map(p => p.Name);
  const platforms = Array.isArray(project.TargetPlatforms) ? project.TargetPlatforms.filter(p => typeof p === 'string') : [];
  return {
    engine: 'Unreal Engine' + (/^\d+\.\d+/.test(version) ? ' ' + version : version ? ' (custom build ' + version.slice(0, 40) + ')' : ''),
    projectFile: posix(path.relative(root, full)),
    setup: !code ? 'Blueprint only (no C++ source)' : code < 40 ? 'Mostly Blueprint, with ' + code + ' C++ source files' + (modules ? ' in ' + modules + ' module' + (modules > 1 ? 's' : '') : '') : 'C++ and Blueprint (' + code + ' C++ source files)',
    ...(platforms.length ? {platforms: platforms.join(', ')} : {}),
    ...(plugins.length ? {plugins: plugins.slice(0, 40).join(', ')} : {}),
  };
}

async function godot(root, dir) {
  const full = path.join(dir, 'project.godot');
  const text = await fs.readFile(full, 'utf8').catch(() => '');
  const version = text.match(/config\/features=PackedStringArray\("(\d+\.\d+)/)?.[1];
  const scripts = await countCode(dir, /\.(gd|cs)$/i);
  return {engine: 'Godot' + (version ? ' ' + version : ''), projectFile: posix(path.relative(root, full)), setup: scripts + ' script files'};
}

async function unity(root, dir) {
  const text = await fs.readFile(path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'), 'utf8').catch(() => '');
  const version = text.match(/m_EditorVersion:\s*(\S+)/)?.[1];
  return {engine: 'Unity' + (version ? ' ' + version : ''), projectFile: posix(path.relative(root, path.join(dir, 'ProjectSettings'))) || 'ProjectSettings'};
}

export async function detectProfile(folder) {
  const root = await fs.realpath(folder);
  const hit = await find(root, (entries, dir) => {
    const names = new Set(entries.map(e => e.name));
    const up = entries.find(e => e.isFile() && /\.uproject$/i.test(e.name));
    if (up) return {kind: 'unreal', dir, file: up.name};
    if (names.has('project.godot')) return {kind: 'godot', dir};
    if (names.has('Assets') && names.has('ProjectSettings')) return {kind: 'unity', dir};
    return null;
  });
  if (!hit) return {found: false};
  const fields = hit.kind === 'unreal' ? await unreal(root, hit.dir, hit.file) : hit.kind === 'godot' ? await godot(root, hit.dir) : await unity(root, hit.dir);
  return {found: true, kind: hit.kind, fields};
}
