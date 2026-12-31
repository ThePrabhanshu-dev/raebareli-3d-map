#!/usr/bin/env node
/**
 * scripts/survey_server.mjs
 * Local facade survey tool. No dependencies.
 *
 *   node scripts/survey_server.mjs            -> http://127.0.0.1:8787/
 *
 * What it does
 *   1. Lists photos in data_raw/survey/ (jpg/png/webp; EXIF GPS is not read, the
 *      building is picked from the baked chunks).
 *   2. You pick a building (id or click a building on the mini list), then click
 *      the four wall corners in order: top-left, top-right, bottom-right,
 *      bottom-left of the facade.
 *   3. The quad is cropped and straightened (homography) into a facade texture
 *      saved in public/facades/f_<id>.jpg (max 512 px).
 *   4. You set floors, kind, colour, roof and shop name. "Save" writes the entry
 *      into data_raw/overrides.json, which scripts/bake_chunks.mjs applies:
 *          { "buildings": { "<id>": { "floors": 3, "k": 1, "color": "#d9c7a8", "shop": "..." } } }
 *   5. Re-run `node scripts/bake_chunks.mjs` to bake the overrides into chunks.
 *
 * Faces and number plates: blur them before saving the photo into data_raw/survey/.
 */
import http from 'node:http';
import { readFile, writeFile, readdir, mkdir, stat } from 'node:fs/promises';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SURVEY_DIR = resolve(ROOT, 'data_raw', 'survey');
const OVERRIDES = resolve(ROOT, 'data_raw', 'overrides.json');
const FACADE_DIR = resolve(ROOT, 'public', 'facades');
const CHUNK_DIR = resolve(ROOT, 'public', 'world', 'chunks');
const PORT = Number(process.env.PORT || 8787);

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

async function listPhotos() {
  try {
    const files = await readdir(SURVEY_DIR);
    return files.filter((f) => MIME[extname(f).toLowerCase()]);
  } catch { return []; }
}

async function loadOverrides() {
  try { return JSON.parse(await readFile(OVERRIDES, 'utf8')); } catch { return { buildings: {} }; }
}

/** Find a building by numeric id across all chunks (returns entry + chunk file). */
async function findBuilding(id) {
  const files = await readdir(CHUNK_DIR);
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const c = JSON.parse(await readFile(resolve(CHUNK_DIR, f), 'utf8'));
    for (const b of c.buildings || []) if (String(b.id) === String(id)) return { b, chunk: f };
  }
  return null;
}

/** Buildings within radius of (x, z) in world meters, for the pick list. */
async function buildingsNear(x, z, radius = 60) {
  const files = await readdir(CHUNK_DIR);
  const out = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const c = JSON.parse(await readFile(resolve(CHUNK_DIR, f), 'utf8'));
    if (Math.abs((c.cx + 0.5) * 250 - x) > 250 + radius || Math.abs((c.cz + 0.5) * 250 - z) > 250 + radius) continue;
    for (const b of c.buildings || []) {
      let sx = 0, sz = 0; const n = b.p.length / 2;
      for (let i = 0; i < n; i++) { sx += b.p[i * 2]; sz += b.p[i * 2 + 1]; }
      const bx = sx / n, bz = sz / n;
      if (Math.hypot(bx - x, bz - z) <= radius) out.push({ id: b.id, n: b.n || '', t: b.t, k: b.k, h: b.h, o: b.o || 0, x: +bx.toFixed(1), z: +bz.toFixed(1) });
    }
  }
  return out.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
}

// Simple in-memory photo coordinates: EXIF GPS is not parsed. The user enters
// the world x,z (from the game's correction mode or from a GPX track).
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Raebareli facade survey</title>
<style>
body{margin:0;font:14px system-ui,Segoe UI,Arial;background:#0f141d;color:#eee;display:flex;flex-direction:column;height:100vh}
header{padding:8px 12px;background:#1a2230;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
main{flex:1;display:flex;min-height:0}
#left{flex:1;position:relative;background:#000;overflow:hidden}
#left img{max-width:100%;max-height:100%;position:absolute;inset:0;margin:auto;user-select:none}
#left canvas{position:absolute;inset:0;width:100%;height:100%;cursor:crosshair}
#right{width:330px;padding:10px;overflow:auto;background:#141b26;border-left:1px solid #2a3547}
label{display:block;margin:6px 0 2px;color:#9fb0c8;font-size:12px}
input,select{width:100%;padding:5px;background:#0f141d;color:#eee;border:1px solid #33445c;border-radius:4px}
button{padding:6px 10px;background:#2a6fdb;color:#fff;border:0;border-radius:4px;cursor:pointer}
button.ghost{background:#33445c}
#blds div{padding:4px;border-bottom:1px solid #222c3a;cursor:pointer}
#blds div:hover{background:#1d2836}
#out{width:100%;margin-top:6px;border:1px solid #33445c;max-height:160px;object-fit:contain}
.small{font-size:11px;color:#8194ad}
</style></head><body>
<header><b>Raebareli facade survey</b>
<span class="small">Photo: <select id="photo"></select></span>
<button class="ghost" id="reload">Reload photos</button>
<span class="small">Click 4 wall corners: top-left → top-right → bottom-right → bottom-left</span>
</header>
<main>
<div id="left"><img id="img"><canvas id="cv"></canvas></div>
<div id="right">
<label>Photo world x (m east)</label><input id="px" value="0" type="number">
<label>Photo world z (m south)</label><input id="pz" value="0" type="number">
<button class="ghost" id="near">List buildings within 60 m</button>
<div id="blds"></div>
<label>Building id</label><input id="bid">
<div class="small" id="binfo"></div>
<label>Floors (1–14)</label><input id="floors" type="number" min="1" max="14">
<label>Height override (m, optional)</label><input id="h" type="number" step="0.1">
<label>Kind</label><select id="k"><option value="">(keep)</option><option value="0">0 residential</option><option value="1">1 commercial</option><option value="2">2 institutional</option><option value="3">3 industrial</option><option value="4">4 religious</option></select>
<label>Wall colour (hex, optional)</label><input id="color" placeholder="#d9c7a8">
<label>Shop / building name</label><input id="shop">
<div style="margin:10px 0"><button id="crop">Make facade texture</button> <button id="save">Save override</button></div>
<img id="out">
<canvas id="fc" width="256" height="256" style="display:none"></canvas>
<div class="small" id="msg"></div>
</div></main>
<script>
const $=id=>document.getElementById(id);
let corners=[], photoUrl='', photoKey='';
async function photos(){ const r=await fetch('/api/photos'); const list=await r.json(); $('photo').innerHTML=list.map(p=>'<option>'+p+'</option>').join(''); if(list.length) loadPhoto(); }
function loadPhoto(){ const p=$('photo').value; if(!p)return; photoKey=p; photoUrl='/survey/'+encodeURIComponent(p)+'?t='+Date.now(); $('img').src=photoUrl; corners=[]; draw(); }
$('photo').onchange=loadPhoto; $('reload').onclick=photos;
const img=$('img'), cv=$('cv'), ctx=cv.getContext('2d');
function fit(){ const r=cv.getBoundingClientRect(); cv.width=r.width; cv.height=r.height; }
new ResizeObserver(()=>{fit();draw();}).observe($('left'));
function draw(){ if(!img.naturalWidth)return; fit(); ctx.clearRect(0,0,cv.width,cv.height);
  const r=img.getBoundingClientRect(), c=cv.getBoundingClientRect();
  const ox=r.left-c.left, oy=r.top-c.top;
  corners.forEach((p,i)=>{ ctx.beginPath(); ctx.arc(ox+p.u*r.width, oy+p.v*r.height, 6, 0, 7); ctx.fillStyle=['#ffd23f','#37e6ff','#2ecc71','#ff4b4b'][i]; ctx.fill(); ctx.strokeStyle='#000'; ctx.stroke(); });
}
cv.addEventListener('click', e=>{ if(corners.length>=4) corners=[]; const r=img.getBoundingClientRect(); const u=(e.clientX-r.left)/r.width, v=(e.clientY-r.top)/r.height; if(u<0||u>1||v<0||v>1)return; corners.push({u,v}); draw(); });
$('near').onclick=async()=>{ const r=await fetch('/api/near?x='+$('px').value+'&z='+$('pz').value); const list=await r.json();
  $('blds').innerHTML=list.map(b=>'<div data-id="'+b.id+'">'+b.id+' · '+(b.n||b.t)+' · kind '+b.k+' · '+b.h+' m'+(b.o?' · Overture':'')+' · '+b.x+','+b.z+'</div>').join('');
  document.querySelectorAll('#blds div').forEach(d=>d.onclick=()=>{$('bid').value=d.dataset.id; showInfo(list.find(b=>String(b.id)===d.dataset.id));}); };
function showInfo(b){ $('binfo').textContent=b?('kind '+b.k+', height '+b.h+' m'+(b.o?' (Overture, zone estimate)':'')):''; }
// homography: 4 image corners -> 256x256 square
function solveH(src,dst){ const A=[],b=[]; for(let i=0;i<4;i++){ const[x,y]=src[i],[X,Y]=dst[i]; A.push([x,y,1,0,0,0,-X*x,-X*y]); b.push(X); A.push([0,0,0,x,y,1,-Y*x,-Y*y]); b.push(Y); }
  // gaussian elimination
  const n=8; for(let i=0;i<n;i++){ let piv=i; for(let r=i+1;r<n;r++) if(Math.abs(A[r][i])>Math.abs(A[piv][i]))piv=r; [A[i],A[piv]]=[A[piv],A[i]]; [b[i],b[piv]]=[b[piv],b[i]];
    for(let r=0;r<n;r++){ if(r===i)continue; const f=A[r][i]/A[i][i]; for(let c=i;c<n;c++)A[r][c]-=f*A[i][c]; b[r]-=f*b[i]; } }
  const h=b.map((v,i)=>v/A[i][i]); return [...h,1]; }
$('crop').onclick=()=>{ if(corners.length!==4){ msg('Click 4 corners first'); return; } if(!img.naturalWidth){ msg('No photo'); return; }
  const S=256, fc=$('fc'), fctx=fc.getContext('2d'); fctx.clearRect(0,0,S,S);
  const r=img.getBoundingClientRect(); const src=corners.map(p=>[p.u*r.width, p.v*r.height]);
  const H=solveH(src,[[0,0],[S,0],[S,S],[0,S]]);
  // draw image to offscreen at native size, then sample each output pixel via inverse mapping approximated by forward splat of source pixels
  const tmp=document.createElement('canvas'); tmp.width=img.naturalWidth; tmp.height=img.naturalHeight; tmp.getContext('2d').drawImage(img,0,0);
  const sx=img.naturalWidth/r.width, sy=img.naturalHeight/r.height;
  const id=fctx.createImageData(S,S);
  for(let y=0;y<S;y++) for(let x=0;x<S;x++){
    // invert homography numerically: search source uv by solving H*[u,v,1]^T = w*[X,Y,1]
    // use adjugate inverse
    const w=H[6]*x+H[7]*y+H[0]*0+1; // placeholder, replaced by explicit inverse below
  }
  // explicit 3x3 inverse
  const h11=H[0],h12=H[1],h13=H[2],h21=H[3],h22=H[4],h23=H[5],h31=H[6],h32=H[7],h33=H[8];
  const det=h11*(h22*h33-h23*h32)-h12*(h21*h33-h23*h31)+h13*(h21*h32-h22*h31);
  for(let y=0;y<S;y++) for(let x=0;x<S;x++){
    const X=x, Y=y;
    const a=( (h22*h33-h23*h32)*X + (h13*h32-h12*h33)*Y + (h12*h23-h13*h22) )/det;
    const b=( (h23*h31-h21*h33)*X + (h11*h33-h13*h31)*Y + (h13*h21-h11*h23) )/det;
    const c=( (h21*h32-h22*h31)*X + (h12*h31-h11*h32)*Y + (h11*h22-h12*h21) )/det;
    const u=a/c, v=b/c; const px=u*sx, py=v*sy;
    if(px<0||py<0||px>=tmp.width||py>=tmp.height)continue;
    const d=tmp.getContext('2d').getImageData(Math.floor(px),Math.floor(py),1,1).data; const o=(y*S+x)*4;
    id.data[o]=d[0]; id.data[o+1]=d[1]; id.data[o+2]=d[2]; id.data[o+3]=255;
  }
  fctx.putImageData(id,0,0);
  $('out').src=fc.toDataURL('image/jpeg',0.85); msg('Facade texture ready ('+S+'x'+S+'). Click Save override to write it.');
};
function msg(t){ $('msg').textContent=t; }
$('save').onclick=async()=>{ const id=$('bid').value.trim(); if(!id){ msg('Pick a building id first'); return; }
  const body={ id, floors: $('floors').value?Number($('floors').value):undefined, h: $('h').value?Number($('h').value):undefined,
    k: $('k').value!==''?Number($('k').value):undefined, color: $('color').value.trim()||undefined, shop: $('shop').value.trim()||undefined,
    facade: $('out').src.startsWith('data:') ? $('out').src : undefined, photo: photoKey };
  const r=await fetch('/api/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const j=await r.json(); msg(j.ok?('Saved override for '+id+(j.facade?' + '+j.facade:'')):('Error: '+j.error));
};
photos();
</script></body></html>`;

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE); return; }
    if (url.pathname === '/api/photos') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(await listPhotos())); return; }
    if (url.pathname === '/api/near') {
      const x = Number(url.searchParams.get('x') || 0), z = Number(url.searchParams.get('z') || 0);
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(await buildingsNear(x, z))); return;
    }
    if (url.pathname === '/api/building') {
      const b = await findBuilding(url.searchParams.get('id'));
      res.writeHead(b ? 200 : 404, { 'content-type': 'application/json' }); res.end(JSON.stringify(b || { error: 'not found' })); return;
    }
    if (url.pathname === '/api/save' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) { chunks.push(c); if (chunks.reduce((a, b) => a + b.length, 0) > 8e6) throw new Error('body too large'); }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const id = String(body.id || '').trim();
      if (!/^\d+$/.test(id)) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'numeric building id required' })); return; }
      const ov = await loadOverrides();
      if (!ov.buildings) ov.buildings = {};
      const entry = ov.buildings[id] || {};
      if (Number.isFinite(body.floors) && body.floors >= 1 && body.floors <= 14) entry.floors = Math.round(body.floors);
      if (Number.isFinite(body.h) && body.h >= 2.6 && body.h <= 60) entry.h = +body.h.toFixed(1);
      if (Number.isInteger(body.k) && body.k >= 0 && body.k <= 4) entry.k = body.k;
      if (typeof body.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.color)) entry.color = body.color;
      if (typeof body.shop === 'string' && body.shop) entry.shop = body.shop.slice(0, 48);
      if (typeof body.photo === 'string' && body.photo) entry.photo = body.photo;
      let facadeRel;
      if (typeof body.facade === 'string' && body.facade.startsWith('data:image/')) {
        await mkdir(FACADE_DIR, { recursive: true });
        const b64 = body.facade.split(',')[1] || '';
        const buf = Buffer.from(b64, 'base64');
        if (buf.length > 500000) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'facade image too large' })); return; }
        const name = `f_${id}.jpg`;
        await writeFile(resolve(FACADE_DIR, name), buf);
        facadeRel = `facades/${name}`;
        entry.facade = facadeRel;
      }
      ov.buildings[id] = entry;
      ov.updatedAt = new Date().toISOString();
      await writeFile(OVERRIDES, JSON.stringify(ov, null, 2));
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, facade: facadeRel, entry })); return;
    }
    if (url.pathname.startsWith('/survey/')) {
      const name = decodeURIComponent(url.pathname.slice(8));
      if (name.includes('/') || name.includes('..')) { res.writeHead(400); res.end(); return; }
      const p = resolve(SURVEY_DIR, name);
      const st = await stat(p);
      res.writeHead(200, { 'content-type': MIME[extname(name).toLowerCase()] || 'application/octet-stream', 'content-length': st.size });
      res.end(await readFile(p)); return;
    }
    res.writeHead(404); res.end('Not found');
  } catch (e) {
    res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String(e) }));
  }
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Facade survey tool: http://127.0.0.1:${PORT}/`);
  console.log(`Photos dir: ${SURVEY_DIR}`);
  console.log(`Overrides file: ${OVERRIDES}`);
});
