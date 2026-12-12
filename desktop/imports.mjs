// Relative ES module imports in a source text: static, re-export, side-effect and literal dynamic forms.
// Shared by stage.mjs (fails before copying) and package-check.mjs (audits the staged output).
import path from 'node:path';
const pattern=/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
export function localImports(file,text){
  return [...text.matchAll(pattern)].map(m=>path.posix.normalize(path.posix.join(path.posix.dirname(file),m[1])));
}
export function missingImports(files){
  // files: Map of project-relative path -> source text. Returns [{from,target}] for unresolved relative imports.
  const missing=[];
  for(const [file,text] of files)if(/\.(?:mjs|js)$/.test(file))for(const target of localImports(file,text))if(!files.has(target))missing.push({from:file,target});
  return missing;
}
