// Build together reviews: the complete material a reviewer needs for one agent's saved revision, split
// into bounded parts, and the coverage record that says which parts were reviewed.
//
// Why: a reviewer may not be able to read files itself (Codex's read-only sandbox can block every
// command on Windows), so the review prompt must carry the whole change. A single prompt cut at a fixed
// size silently loses the rest; here nothing is cut. Large changes become several parts, each reviewed
// in its own turn, and the merge waits until every part has a verdict.
//
// Rules (see test/review-material.test.mjs and test/review-recovery.test.mjs):
// - Every changed file appears in the manifest with its status and Git blob id. Text diffs are split
//   into parts of at most `partLimit` characters; a file larger than that spans several parts.
//   Binary files get manifest-only segments (with their blob id), so even binary-only changes get a turn.
//   Text and binary segments never share a part: missing binary evidence must not fail unrelated text.
// - A part's id is a hash of the reviewed commit and the part's text, so a new commit invalidates every
//   earlier verdict, and the same commit reproduces the same parts after a restart.
// - A part that already got a verdict is not reviewed again. A part the reviewer could not verify is not
//   reviewed again in the same task run (no identical automatic repeats); the user's Retry runs it once more.
// - Over `maxParts` parts the review is not attempted at all: the merge stays blocked with that reason.
import { createHash } from 'node:crypto';
import { git } from './workspaces.mjs';
import {snapshotChanges} from './snapshots.mjs';

export const partLimit = 60000;
export const maxParts = 12;

const sha = text => createHash('sha1').update(text).digest('hex');
// Review order: code first, then tests, then documentation, then recorded evidence (logs, results).
const rank = file => /(^|\/)(docs\/screenshots|evidence|checks)\//.test(file) || /\.(txt|log)$/i.test(file) ? 3
  : /(^|\/)test\//.test(file) || /\.test\.[cm]?js$/.test(file) ? 1
  : /\.md$/i.test(file) || /(^|\/)docs\//.test(file) ? 2 : 0;
// Group text before binary within each rank so alternating filenames do not inflate part counts.
const reviewOrder = (a, b) => rank(a.path) - rank(b.path) || Number(a.binary) - Number(b.binary) || a.path.localeCompare(b.path);

// Splits one text into pieces of at most `limit` characters, on line boundaries where possible.
function split(text, limit) {
  if (text.length <= limit) return [text];
  const pieces = [];
  let current = '';
  for (const line of text.split(/(?<=\n)/)) {
    if (current && current.length + line.length > limit) { pieces.push(current); current = ''; }
    if (line.length > limit) { for (let i = 0; i < line.length; i += limit) pieces.push(line.slice(i, i + limit)); continue; }
    current += line;
  }
  if (current) pieces.push(current);
  return pieces;
}

// The complete review material for `commit` against `base` in the repository at `top`.
// Returns {commit, key, manifest:[{path, status, binary, blob, added, removed}], parts:[{index, id, files, text}], tooLarge}.
export async function reviewMaterial(top, base, commit, {limit = partLimit} = {}) {
  const numstat = (await git(['diff', '--no-renames', '--numstat', '-z', base, commit], {cwd: top})).split('\0').filter(Boolean);
  const status = (await git(['diff', '--no-renames', '--name-status', '-z', base, commit], {cwd: top})).split('\0').filter(Boolean);
  const manifest = [];
  for (let i = 0; i < status.length; i += 2) manifest.push({path: status[i + 1], status: status[i][0], binary: false, added: 0, removed: 0, blob: null});
  const byPath = new Map(manifest.map(f => [f.path, f]));
  for (const row of numstat) {
    const [added, removed, file] = row.split('\t');
    const f = byPath.get(file);
    if (!f) continue;
    if (added === '-') f.binary = true; else { f.added = +added; f.removed = +removed; }
  }
  for (const f of manifest) {
    const r = await git(['rev-parse', '--verify', '--quiet', (f.status === 'D' ? base : commit) + ':' + f.path], {cwd: top, allowFail: true});
    f.blob = r.ok ? String(r.stdout).trim() : null;
  }
  manifest.sort(reviewOrder);
  // Per-file diffs, packed into parts in review order.
  const segments = [];
  for (const f of manifest) {
    const text = f.binary
      ? 'Binary change (content not embedded):\n' + manifestText({manifest: [f]}) + '\n'
      : await git(['diff', '--no-renames', '--no-color', '-U4', base, commit, '--', f.path], {cwd: top});
    const pieces = split(text, limit);
    pieces.forEach((t, i) => segments.push({path: f.path, binary: f.binary, segment: pieces.length > 1 ? (i + 1) + ' of ' + pieces.length : null, text: t}));
  }
  const parts = [];
  let current = null;
  for (const s of segments) {
    if (!current || current.binary !== s.binary || current.text.length + s.text.length > limit) { current = {files: [], text: '', binary: s.binary}; parts.push(current); }
    current.files.push(s.segment ? s.path + ' (section ' + s.segment + ')' : s.path);
    current.text += s.text.endsWith('\n') ? s.text : s.text + '\n';
  }
  parts.forEach((p, i) => { p.index = i; p.id = sha(commit + '\0' + p.text).slice(0, 16); });
  const key = sha(commit + '\0' + parts.map(p => p.id).join(',')).slice(0, 16);
  return {commit, key, manifest, parts, tooLarge: parts.length > maxParts};
}

// No Git commands, index or repository are involved. Both sides must be immutable captures made
// with createSnapshots.capture/begin. Full-file replacement hunks preserve all text without an
// expensive quadratic diff and make a saved review reproducible after a restart.
export async function filesystemReviewMaterial(before, after, {readObject, only = null, limit = partLimit} = {}) {
  if(typeof readObject!=='function')throw new TypeError('readObject is required');
  if(!Number.isSafeInteger(limit)||limit<128)throw new RangeError('Review part limit must be at least 128');
  const changes=snapshotChanges(before,after,{only});
  const manifest=[],segments=[];
  const revision=sha(JSON.stringify(changes.map(c=>[c.path,before.files[c.path],after.files[c.path]])));
  const lines=buffer=>{
    if(!buffer?.length)return [];
    const text=buffer.toString('utf8'),list=text.split('\n');
    if(text.endsWith('\n'))list.pop();
    return list;
  };
  const textSide=(buffer,prefix)=>lines(buffer).map(line=>prefix+line+'\n').join('')+
    (buffer?.length&&buffer.at(-1)!==10?'\\ No newline at end of file\n':'');
  for(const c of changes.sort((a,b)=>rank(a.path)-rank(b.path)||a.path.localeCompare(b.path))){
    const a=Object.hasOwn(before.files,c.path)?before.files[c.path]:null,b=Object.hasOwn(after.files,c.path)?after.files[c.path]:null;
    // A null hash means the snapshot deliberately kept metadata only. Only a recorded
    // hash whose bytes cannot be retrieved and verified is missing review evidence.
    const contentOmitted=!!((a&&!a.hash)||(b&&!b.hash));
    let old=null,next=null,unavailable=false;
    try{
      if(a?.hash)old=await readObject(a.hash);
      if(b?.hash)next=await readObject(b.hash);
      for(const [entry,buffer] of [[a,old],[b,next]])if(entry?.hash&&(!buffer||createHash('sha256').update(buffer).digest('hex')!==entry.hash))unavailable=true;
    }catch{unavailable=true;}
    const binary=contentOmitted||unavailable||[old,next].some(buffer=>buffer&&(buffer.includes(0)||!Buffer.from(buffer.toString('utf8'),'utf8').equals(buffer)));
    const metadata=entry=>entry?{size:entry.size??null,type:entry.type||'file',contentKept:!!entry.hash}:null;
    const f={path:c.path,status:{added:'A',modified:'M',deleted:'D'}[c.status],binary,unavailable,contentOmitted,
      before:metadata(a),after:metadata(b),
      blob:b?.hash||a?.hash||null,added:binary?0:lines(next).length,removed:binary?0:lines(old).length};
    manifest.push(f);
    const text=unavailable?'Contents unavailable; cannot verify this change from the saved snapshot:\n'+manifestText({manifest:[f]})+'\n'
      :contentOmitted?'Snapshot metadata only (contents not kept; content not embedded):\n'+manifestText({manifest:[f]})+'\n'
      :binary?'Binary change (content not embedded):\n'+manifestText({manifest:[f]})+'\n'
      :'diff --snapshot '+JSON.stringify(c.path)+'\n'+
        (a?.mode!==b?.mode?'File mode: '+(a?.mode?.toString(8)||'absent')+' → '+(b?.mode?.toString(8)||'absent')+'\n':'')+
        '--- '+(a?JSON.stringify('a/'+c.path):'/dev/null')+'\n+++ '+(b?JSON.stringify('b/'+c.path):'/dev/null')+'\n'+
        '@@ -'+(old?.length?'1':'0')+','+lines(old).length+' +'+(next?.length?'1':'0')+','+lines(next).length+' @@\n'+textSide(old,'-')+textSide(next,'+');
    const pieces=split(text,limit);
    pieces.forEach((text,i)=>segments.push({text,binary,path:c.path,file:c.path+(pieces.length>1?' (section '+(i+1)+' of '+pieces.length+')':'')}));
  }
  manifest.sort(reviewOrder);
  segments.sort(reviewOrder);
  const parts=[];
  for(const segment of segments){
    let current=parts.at(-1);
    if(!current||current.binary!==segment.binary||current.text.length+segment.text.length>limit){current={files:[],text:'',binary:segment.binary};parts.push(current);}
    current.files.push(segment.file);current.text+=segment.text;
  }
  parts.forEach((p,i)=>{p.index=i;p.id=sha(revision+'\0'+p.text).slice(0,16);});
  return {commit:revision,revision,key:sha(revision+'\0'+parts.map(p=>p.id).join(',')).slice(0,16),manifest,parts,
    tooLarge:parts.length>maxParts,unavailable:manifest.filter(f=>f.unavailable).map(f=>f.path),source:'filesystem'};
}

// The manifest as the reviewer sees it.
export function manifestText(material, name = f => f) {
  const metadata=entry=>entry?entry.type+', '+(entry.size==null?'size unknown':entry.size+' bytes')+(entry.contentKept?'':', contents not kept'):'absent';
  return material.manifest.map(f => '- ' + ({A: 'added', M: 'modified', D: 'deleted'}[f.status] || f.status) + ' ' + name(f.path) +
    (f.binary ? ' (binary, not shown; blob ' + (f.blob || '?').slice(0, 12) + ')' : ' (+' + f.added + ' −' + f.removed + ', blob ' + (f.blob || '-').slice(0, 12) + ')')+
    (f.before!==undefined?' [before: '+metadata(f.before)+'; after: '+metadata(f.after)+']':'')).join('\n');
}

// What a reviewer receives for one part.
export function partNote(material, part, {author, name = f => f}) {
  const n = material.parts.length;
  const hasBinary = part.binary ?? material.manifest.some(f => f.binary && part.files.some(file => file === f.path || file.startsWith(f.path + ' (section ')));
  return [
    'Revision under review: ' + material.commit + ' (material ' + material.key + ').',
    'Every file ' + author + ' changed (' + material.manifest.length + '):', manifestText(material, name),
    hasBinary && material.manifest.some(f=>f.contentOmitted)?'Files whose contents were not kept by the snapshot are reviewed like binary changes. Their before/after sizes and types are listed; their contents are not embedded. Use the working files or other evidence to assess them.': '',
    n > 1 ? 'The change is split into ' + n + ' parts to bound each turn and keep text separate from binary evidence. This is part ' + (part.index + 1) + ' of ' + n +
      ', covering: ' + part.files.map(name).join(', ') + '. Review only this part; the other parts get their own turns, so do not report them as missing. Coverage is "Full" when you saw all of this part.'
      : hasBinary ? 'This is the complete review material; binary contents are not embedded.' : 'This is the complete change: nothing is cut. Coverage is "Full" when you saw all of it.',
    hasBinary ? 'Binary changes have manifest entries in the parts that cover them. For binaries covered by this part, inspect the files in the working directory or other available evidence. A manifest entry or blob id alone does not verify binary contents. If the available evidence is insufficient, report Coverage as Partial and Verdict as Could not verify.' : '',
    hasBinary ? 'The material below contains exact text diffs and manifest entries for binary changes; it does not contain the binary contents.'
      : 'You do not need to read files yourself: the diff below is the exact change. If you can read the working directory, you may use it for context.',
    '```diff', part.text.replace(/```/g, '`​``'), '```'
  ].filter(Boolean).join('\n');
}

// Coverage record: `review` is what is saved for the author ({key, commit, parts:{[id]:{outcome,...}}}).
// Parts that still need a reviewer turn in task run `job`: not reviewed yet, or (once per later run) not verified.
export function pendingParts(material, review, job) {
  const done = review?.key === material.key ? review.parts || {} : {};
  return material.parts.filter(p => {
    const r = done[p.id];
    if (!r) return true;
    if (r.outcome === 'unverified') return r.job !== job;
    return false;
  });
}

// Aggregate outcome of a review record against its material: pass only when every part passed.
// Returns {outcome:'pass'|'changes'|'unverified', reason, reviewed, total, missing:[files]}.
export function summarize(material, review) {
  const parts = review?.key === material.key ? review.parts || {} : {};
  const total = material.parts.length;
  const results = material.parts.map(p => ({part: p, r: parts[p.id]}));
  const missing = [...new Set(results.filter(x => x.r?.outcome !== 'pass').flatMap(x => x.part.files))];
  const reviewed = results.filter(x => x.r).length;
  if (material.tooLarge) return {outcome: 'unverified', reason: 'too-large', reviewed: 0, total, missing};
  if(material.unavailable?.length)return {outcome:'unverified',reason:'unavailable',reviewed,total,missing:[...new Set([...missing,...material.unavailable])]};
  if (results.some(x => x.r?.outcome === 'changes')) return {outcome: 'changes', reason: 'changes', reviewed, total, missing};
  if (results.every(x => x.r?.outcome === 'pass')) return {outcome: 'pass', reason: null, reviewed, total, missing: []};
  if (results.some(x => x.r?.outcome === 'unverified')) return {outcome: 'unverified', reason: 'reviewer', reviewed, total, missing};
  return {outcome: 'unverified', reason: 'not-reviewed', reviewed, total, missing};
}

// The review state of one author's saved work, for the merge check and for Details (server pairView).
// state: 'none' (nothing to review), 'waiting' (no review yet), 'stale' (work changed after the review),
// 'pass', 'changes', 'blocked'. action: what the user can do: 'retry' (Retry the task: runs only the
// parts that still need a verdict), 'split' (too large: split or reassign the work), or null.
export function reviewState(w, names = {}) {
  const who = a => names[a] || a;
  if (!w?.commit || !w.files?.length) return {state: 'none'};
  const r = w.review;
  if (!r) return {state: 'waiting', action: 'retry', text: 'Not reviewed yet.'};
  const base = {by: r.by, reviewed: r.reviewed ?? null, total: r.total ?? null, missing: r.missing || [], reason: r.reason || null};
  if (r.commit !== w.commit) return {...base, state: 'stale', action: 'retry', text: who(r.by) + '’s review is out of date: the work changed after it.'};
  if (r.outcome === 'pass') return {...base, state: 'pass', action: null, text: who(r.by) + ' passed it.'};
  // Keep both kinds of blocker visible even when Changes needed wins the aggregate verdict.
  // Part records are tied to this saved revision; legacy records have no trustworthy part counts.
  const records = r.key && r.parts && typeof r.parts === 'object' ? Object.values(r.parts) : [];
  const filesFor = outcome => [...new Set(records.filter(p => p?.outcome === outcome).flatMap(p => Array.isArray(p.files) ? p.files.filter(f => typeof f === 'string') : []))];
  const fileList = files => files.slice(0, 8).join(', ') + (files.length > 8 ? ', …' : '');
  const repairs = filesFor('changes'), evidence = filesFor('unverified');
  const progress = Number.isSafeInteger(r.total) && r.total > 0 && Number.isSafeInteger(r.reviewed) && r.reviewed >= 0 && r.reviewed <= r.total
    ? ' Reviewed ' + r.reviewed + ' of ' + r.total + ' parts.' : '';
  const coverage = progress ? progress + ' These are verdicts recorded, not necessarily passed.' : '';
  const mixed = (repairs.length ? ' Outstanding repairs: ' + fileList(repairs) + '.' : '') +
    (evidence.length ? ' Missing verification evidence: ' + fileList(evidence) + '.' : '');
  if (r.outcome === 'changes') return {...base, state: 'changes', action: 'retry', text: who(r.by) + ' asks for changes.' + mixed + coverage +
    ' Resolve the findings before retrying fixes.' + (evidence.length ? ' Supply reviewable evidence for the unverified parts too; an unchanged retry may block again.' : '')};
  // Legacy record (before parts): a single review of a diff that was cut off.
  if (!r.key) return {...base, state: 'blocked', reason: r.truncated ? 'truncated' : 'reviewer', action: 'retry',
    text: who(r.by) + ' could not verify it' + (r.truncated ? ' (the change was too large to show in full). Retry sends the complete change in parts.' : '. Supply reviewable evidence before retrying; an unchanged retry may block again.')};
  if (r.reason === 'too-large') return {...base, state: 'blocked', action: 'split',
    text: 'The change is too large to review (' + r.total + ' parts, limit ' + maxParts + '). Split the work into smaller tasks or remove generated files from it.'};
  if(r.reason==='unavailable')return {...base,state:'blocked',action:'split',
    text:'Saved contents are unavailable for part of this change.' + mixed + ' Restore the missing review evidence or split the task; a retry alone cannot verify those files.'};
  const files = base.missing.length ? ' Not verified: ' + fileList(base.missing) + '.' : '';
  if (r.reason === 'not-reviewed') return {...base, state: 'blocked', action: 'retry', text: who(r.by) + ' has not reviewed all of it yet.' + progress + files + ' Retry reviews only the rest.'};
  return {...base, state: 'blocked', action: 'retry', text: who(r.by) + ' could not verify parts of this change.' + coverage + files +
    ' Receiving review material does not establish verification. Supply reviewable files or supporting evidence before retrying those parts; an unchanged retry may block again. Split or reassign work if the evidence cannot be obtained.'};
}
