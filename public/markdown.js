// Minimal, safe Markdown for agent output. Everything is HTML-escaped first; only a fixed set of
// tags is produced, and links are limited to http(s) URLs and files inside the project.
// Remote images are not fetched until the reader asks (options.loaded holds the URLs they allowed),
// so a crafted image link cannot send data anywhere just by being displayed.

import {reviewFindings,parseReviewFindings} from './review-findings.js';

export const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const fence=/^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]{0,30})\s*$/;

// The block parser has escaped the input once. Decode that layer before building a URL.
const chars = {'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'"};
const decode = text => text.replace(/&(?:amp|lt|gt|quot|#39);/g, match => chars[match]);

// A project file reference: relative or absolute local path, never a URL scheme or network share.
function localTarget(raw, base) {
  if (!raw || /^[\\/]{2}/.test(raw) || raw.startsWith('#')) return null;
  let file = raw;
  if (/^file:\/\//i.test(file)) file = file.replace(/^file:\/\/\/?/i, '');
  else if (/^[a-z][a-z\d+.-]*:/i.test(file) && !/^[a-z]:[\\/]/i.test(file)) return null;
  try { file = decodeURIComponent(file); } catch {}
  if (base && !/^([a-z]:)?[\\/]/i.test(file)) file = base + '/' + file.replace(/^\.\//, '');
  return file;
}
export const fileURL = (project, file, download) =>
  '/api/file?' + new URLSearchParams({project, path: file, ...(download ? {download: '1'} : {})});

function imageSource(target, project, base) {
  const raw = decode(target);
  if (/^https:\/\//i.test(raw)) {
    try { return {remote: new URL(raw).href}; } catch { return null; }
  }
  if (/^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/]+=*$/i.test(raw)) return {src: raw};
  const file = project && localTarget(raw, base);
  return file && /\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i.test(file) ? {src: fileURL(project, file), file} : null;
}

// Inline code that looks like a file path ("src/app.js", "D:\\x\\notes.md:12"). The app checks which
// ones exist in the project and makes only those clickable.
const pathPattern = /^(?:[a-z]:[\\/]|\.{1,2}[\\/])?(?:[\w@~$()[\]+=,.' -]+[\\/])*[\w@~$()[\]+=,.' -]*[\w)\]-]\.[a-z][a-z0-9]{0,9}(?::\d+(?::\d+)?|#L\d+)?$/i;
export function looksLikePath(text) {
  const value = decode(text);
  return value.length >= 3 && value.length <= 300 && !/^\d/.test(value) && !/\s{2}|^\s|\s$/.test(value) &&
    (value.match(/ /g) || []).length <= 3 && pathPattern.test(value);
}

function inline(text, project, options={}){
  // Code spans and link targets are set aside so emphasis rules cannot alter them.
  const held=[];
  const hold=html=>{held.push(html);return '\u0000'+(held.length-1)+'\u0000';};
  const anchor=(url,label)=>'<a href="'+url+'" target="_blank" rel="noopener noreferrer">'+label+'</a>';
  const labelled=(html,label)=>{const i=held.length;held.push(null);held[i]=html.replace('\u0001','\u0001'+i+'\u0001');return '\u0002'+i+'\u0002'+label+'\u0003';};
  let out=text.replace(/`([^`\n]+)`/g,(_,code)=>hold(project&&looksLikePath(code)?'<code class="path" data-path="'+esc(localTarget(decode(code))??decode(code))+'">'+code+'</code>':'<code>'+code+'</code>'));
  out=out
    .replace(/!\[([^\]\n]*)\]\((?:&lt;([^\n]*?)&gt;|((?:[^()\n]|\([^()\n]*\))+?))\)/g,(whole,alt,angled,plain)=>{
      const source=imageSource((angled??plain).trim(),project,options.base);
      if(!source)return hold(alt||'Image unavailable');
      if(source.remote&&!options.loaded?.has(source.remote)){
        let host='';try{host=new URL(source.remote).host;}catch{}
        return hold('<button type="button" class="remote-image" data-remote="'+esc(source.remote)+'" data-alt="'+alt+'" title="'+esc(source.remote)+'"><b>Load image</b><span>'+(alt?alt+' · ':'')+esc(host)+'</span></button>');
      }
      return hold('<img class="reply-image" src="'+esc(source.remote||source.src)+'"'+(source.file?' data-file="'+esc(source.file)+'"':'')+' alt="'+alt+'" loading="lazy" decoding="async" referrerpolicy="no-referrer">');
    })
    .replace(/\[([^\]\n]{1,300})\]\((https?:\/\/[^\s)]{1,2000})\)/g,(_,label,url)=>labelled(anchor(url,'\u0001'),label))
    .replace(/\[([^\]\n]{1,300})\]\((?:&lt;([^\n]*?)&gt;|([^\s()]{1,1000}))\)/g,(whole,label,angled,plain)=>{
      const file=project&&localTarget(decode(angled??plain),options.base);
      return file?labelled('<a href="#" class="filelink" data-file="'+esc(file)+'">\u0001</a>',label):whole;
    })
    .replace(/(^|[\s(])(https?:\/\/[^\s<)\u0000-\u0003]{3,2000})/g,(_,lead,url)=>{
      const trail=url.match(/[.,;:!?]+$/)?.[0]||'';const clean=trail?url.slice(0,-trail.length):url;
      return lead+hold(anchor(clean,clean))+trail;
    })
    .replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?!\w)/g,'$1<em>$2</em>')
    .replace(/(^|[^\w])_([^_\s][^_\n]*?)_(?!\w)/g,'$1<em>$2</em>');
  // Labelled links keep their (formatted) label text.
  out=out.replace(/\u0002(\d+)\u0002([\s\S]*?)\u0003/g,(_,i,label)=>held[i].replace('\u0001'+i+'\u0001',label));
  return out.replace(/\u0000(\d+)\u0000/g,(_,i)=>held[i]);
}

function table(rows, render){
  const cells=row=>row.trim().replace(/^\||\|$/g,'').split('|').map(c=>c.trim());
  const head=cells(rows[0]),body=rows.slice(2).map(cells);
  return '<div class="mdtable"><table><thead><tr>'+head.map(c=>'<th>'+render(c)+'</th>').join('')+'</tr></thead><tbody>'+
    body.map(r=>'<tr>'+head.map((_,i)=>'<td>'+render(r[i]??'')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}

export function markdown(source, project, options={}){
  const render=text=>inline(text,project,options);
  const lines=esc(String(source??'').replace(/\r\n?/g,'\n')).split('\n');
  const html=[];let i=0,para=[];
  const flush=()=>{if(para.length){html.push('<p>'+render(para.join('\n')).replace(/\n/g,'<br>')+'</p>');para=[];}};
  while(i<lines.length){
    const line=lines[i];
    const open=line.match(fence);
    if(open){
      flush();const code=[];i++;
      while(i<lines.length&&!(lines[i].trim().startsWith(open[1][0].repeat(3))&&fence.test(lines[i])))code.push(lines[i++]);
      i++;
      if(open[2]==='relay-continuity'){
        html.push('<details class="todo-update"><summary>Task continuity report</summary><pre><code>'+code.join('\n')+'</code></pre></details>');
        continue;
      }
      if(open[2]==='relay-todos'){
        try{
          const value=JSON.parse(decode(code.join('\n')));
          if(Array.isArray(value.items)&&value.items.length&&value.items.every(item=>item&&typeof item.text==='string'&&['pending','in_progress','done','blocked'].includes(item.status))){
            const labels={pending:'To do',in_progress:'In progress',done:'Done',blocked:'Blocked'};
            html.push('<details class="todo-update"><summary>Updated session checklist</summary><ul>'+value.items.map(item=>'<li>'+esc(item.text)+' <small>('+labels[item.status]+')</small></li>').join('')+'</ul></details>');continue;
          }
        }catch{}
      }
      if(open[2]==='relay-review'){
        try{
          const result=reviewFindings(JSON.parse(decode(code.join('\n'))));
          if(!result.error){
            html.push(result.findings.length?'<div class="review-findings">'+result.findings.map(f=>'<p><strong>'+esc(f.kind==='suggestion'?'Suggestion: ':'Blocking finding: ')+render(esc(f.issue))+'</strong></p>'+
              ['evidence','impact','fix','check'].filter(k=>f[k]).map(k=>'<p><strong>'+({evidence:'Evidence',impact:'Impact',fix:'Fix',check:'Verification'}[k])+':</strong> '+render(esc(f[k]))+'</p>').join('')).join('')+'</div>':'<p>No blocking findings.</p>');
            continue;
          }
        }catch{}
      }
      html.push('<div class="code"><button type="button" class="copy" data-copy-code title="Copy code">Copy</button><pre><code>'+code.join('\n')+'</code></pre></div>');
      continue;
    }
    if(!line.trim()){flush();i++;continue;}
    const h=line.match(/^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if(h){flush();const level=Math.min(6,h[1].length+2);html.push('<h'+level+'>'+render(h[2])+'</h'+level+'>');i++;continue;}
    if(/^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line)){flush();html.push('<hr>');i++;continue;}
    if(/^\s*\|.*\|\s*$/.test(line)&&/^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i+1]||'')&&lines[i+1].includes('-')){
      flush();const rows=[];while(i<lines.length&&/^\s*\|.*\|\s*$/.test(lines[i]))rows.push(lines[i++]);
      html.push(table(rows,render));continue;
    }
    if(/^ {0,3}&gt;\s?/.test(line)){
      flush();const quote=[];while(i<lines.length&&/^ {0,3}&gt;\s?/.test(lines[i]))quote.push(lines[i++].replace(/^ {0,3}&gt;\s?/,''));
      html.push('<blockquote>'+render(quote.join('\n')).replace(/\n/g,'<br>')+'</blockquote>');continue;
    }
    const item=/^(\s*)([-*•+]|\d{1,3}[.)])\s+(.*)$/;
    if(item.test(line)){
      flush();
      const ordered=/\d/.test(line.match(item)[2]);
      const items=[];
      while(i<lines.length){
        const m=lines[i].match(item);
        if(m&&/\d/.test(m[2])===ordered){items.push(m[3]);i++;continue;}
        // Indented continuation lines belong to the previous item.
        if(items.length&&/^\s{2,}\S/.test(lines[i])&&!item.test(lines[i])){items[items.length-1]+='\n'+lines[i].trim();i++;continue;}
        if(items.length&&m&&/^\s{2,}/.test(m[1])){items[items.length-1]+='\n• '+m[3];i++;continue;}
        break;
      }
      const tag=ordered?'ol':'ul';
      html.push('<'+tag+'>'+items.map(t=>'<li>'+render(t).replace(/\n/g,'<br>')+'</li>').join('')+'</'+tag+'>');
      continue;
    }
    para.push(line);i++;
  }
  flush();
  return html.join('');
}

// First meaningful line, for collapsed summaries.
export function summary(text,limit=140){
  if(/^\s*(?:`{3,}|~{3,})relay-review\s*\r?\n/.test(String(text||''))){
    const review=parseReviewFindings(text);
    if(!review.error&&!review.missing){
      const label=review.findings[0]?.issue||'No blocking findings';
      return label.length>limit?label.slice(0,limit-1)+'…':label;
    }
  }
  // Prefer body text over headings (a brief starts with "## Goal").
  const lines=String(text||'').split('\n');
  const clean=l=>l.replace(/^[#>*\-\s]+/,'').replace(/\*\*/g,'').trim();
  const line=clean(lines.find(l=>!/^\s*#/.test(l)&&clean(l).length>2)||lines.find(l=>clean(l).length>2)||'');
  return line.length>limit?line.slice(0,limit-1)+'…':line;
}

// "### Option A: Title" headings produced by the Explore options route.
export function parseOptions(text){
  const options=[];
  for(const m of String(text||'').matchAll(/^#{2,4}\s*\**Option\s+([A-Z0-9]{1,2})\**\s*[:.—–-]\s*(.+?)\**\s*$/gim))
    options.push({key:m[1].toUpperCase(),title:m[2].replace(/\*\*/g,'').trim()});
  return options;
}
