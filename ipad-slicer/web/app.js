import * as THREE from 'three';
import { OrbitControls } from '/OrbitControls.js';
import { nacti } from '/modely.js';

const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const doba = t => (t || '').replace(/(\d+)d/, '$1 d').replace(/(\d+)h/, '$1 h').replace(/(\d+)m/, '$1 min').replace(/(\d+)s/, '$1 s');
const cislo = (x, m = 1) => x.toLocaleString('cs-CZ', { maximumFractionDigits: m });
let PLOCHA = [256, 256, 256], nabidka = null, uloha = null, stav = null, karta = 'priprava', slicuje = null;

// ---------- spojení se serverem ----------
let pin = new URLSearchParams(location.hash.slice(1)).get('pin') || localStorage.pin || '';
async function api(cesta, volby = {}) {
  let o;
  try {
    o = await fetch('/api/' + cesta, { ...volby, headers: { 'X-Pin': pin, ...volby.headers } });
  } catch { throw new Error('Počítač se slicerem neodpovídá. Běží na něm start.bat?'); }
  if (o.status === 401) { otevriPin(); throw new Error('Zadej PIN.'); }
  if (!o.ok) throw new Error((await o.json().catch(() => ({}))).chyba || 'Server vrátil chybu.');
  return o;
}
const json = (cesta, telo) => api(cesta, telo && { method: 'POST', body: JSON.stringify(telo) }).then(o => o.json());
function otevriPin() { if (!$('#dPin').open) $('#dPin').showModal(); }
$('#dPin').addEventListener('cancel', e => e.preventDefault());
$('#dPin form').addEventListener('submit', async e => {
  e.preventDefault();
  pin = $('#pin').value.trim();
  try { await start(); $('#dPin').close(); } catch (ch) { $('#zpravaP').textContent = ch.message === 'Zadej PIN.' ? 'PIN nesouhlasí.' : ch.message; }
});

// ---------- 3D ----------
const platno = $('#platno'), r = new THREE.WebGLRenderer({ canvas: $('#c'), antialias: true });
r.setPixelRatio(Math.min(devicePixelRatio, 2));
r.setClearColor(0x0a0b0d);
const scena = new THREE.Scene(), kamera = new THREE.PerspectiveCamera(40, 1, 1, 4000);
kamera.up.set(0, 0, 1);
const ovl = new OrbitControls(kamera, r.domElement);
scena.add(new THREE.HemisphereLight(0xffffff, 0x3a3c42, 2.2));
const svetlo = new THREE.DirectionalLight(0xffffff, 2);
svetlo.position.set(-150, -250, 400);
scena.add(svetlo);
const modely = new THREE.Group(), drahy = new THREE.Group(), stul = new THREE.Group();
scena.add(modely, drahy, stul);
drahy.visible = false;

let ceka = false;
function kresli() {
  if (ceka) return;
  ceka = true;
  requestAnimationFrame(() => { ceka = false; r.render(scena, kamera); });
}
ovl.addEventListener('change', kresli);
new ResizeObserver(() => {
  const { clientWidth: w, clientHeight: h } = platno;
  if (!w || !h) return;
  r.setSize(w, h, false);
  kamera.aspect = w / h;
  kamera.updateProjectionMatrix();
  kresli();
}).observe(platno);

function postavStul() {
  const [X, Y, Z] = PLOCHA, b = [], s = [];
  for (let i = 0; i <= X; i += 16) (i % 64 ? b : s).push(i, 0, 0, i, Y, 0);
  for (let i = 0; i <= Y; i += 16) (i % 64 ? b : s).push(0, i, 0, X, i, 0);
  const cary = (p, barva) => new THREE.LineSegments(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3)), new THREE.LineBasicMaterial({ color: barva }));
  const ram = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(X, Y, Z)), new THREE.LineBasicMaterial({ color: 0x2a2b2f }));
  ram.position.set(X / 2, Y / 2, Z / 2);
  stul.add(cary(b, 0x1e1f23), cary(s, 0x3a3b40), cary([0, 0, 0, 40, 0, 0, 0, 0, 0, 0, 40, 0], 0x6b82a0), ram);
  ovl.target.set(X / 2, Y / 2, 20);
  kamera.position.set(X / 2 - 120, Y / 2 - 420, 330);
  ovl.update();
}

// ---------- modely ----------
let vybrany = null, pokladam = false;
const BARVA = 0xc7c5bf, BARVA_V = 0x8fa6c4;
function kvadr(m) { m.updateMatrixWorld(true); return new THREE.Box3().setFromObject(m, true); }
function usad(m) { m.position.z -= kvadr(m).min.z; }
function pridej(pozice, nazev) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pozice), 3));
  g.computeBoundingBox();
  const s = g.boundingBox.getCenter(new THREE.Vector3());
  g.translate(-s.x, -s.y, -s.z);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: BARVA, roughness: .75, side: THREE.DoubleSide }));
  m.name = nazev;
  m.position.set(PLOCHA[0] / 2, PLOCHA[1] / 2, 0);
  modely.add(m);
  usad(m);
  return m;
}
function vyber(m) {
  vybrany = m;
  modely.children.forEach(x => x.material.color.set(x === m ? BARVA_V : BARVA));
  if (m) $('#meritko').value = cislo(m.scale.x * 100, 2);
  pokladej(false);
  obnov();
}
function pokladej(z) {
  pokladam = z;
  $('[data-n=plocha]').classList.toggle('zap', z);
}
function problem() {
  for (const m of modely.children) {
    const k = m.userData.k;
    if (k.min.x < 0 || k.min.y < 0 || k.max.x > PLOCHA[0] || k.max.y > PLOCHA[1] || k.max.z > PLOCHA[2] + .01) return `${m.name} přesahuje tiskovou plochu.`;
  }
  return '';
}
function obnov() {
  const priprava = karta === 'priprava', n = modely.children.length;
  modely.children.forEach(m => { m.userData.k = kvadr(m); });
  $('#prazdno').hidden = !priprava || n > 0;
  $('#nastroje').hidden = !priprava || !vybrany;
  $('#posuvnik').hidden = karta !== 'vrstvy';
  let t = '';
  if (priprava && vybrany) {
    const v = vybrany.userData.k.getSize(new THREE.Vector3());
    t = `${vybrany.name}\n${cislo(v.x)} × ${cislo(v.y)} × ${cislo(v.z)} mm`;
    if (Math.max(v.x, v.y, v.z) < 3) t += '\nModel je velmi malý. Není v palcích nebo metrech?';
  }
  if (priprava && pokladam) t += '\nKlepni na plochu, která má ležet na podložce.';
  const p = problem();
  if (priprava && p) t += '\n' + p;
  $('#info').textContent = t;
  $('#slicovat').disabled = !n || !!p || !nabidka;
  kresli();
}
function zmeneno() {
  if (uloha) { uloha = null; $('[data-karta=vrstvy]').disabled = true; uklidDrahy(); }
  obnov();
}
function rozmisti() {
  const mezera = 6, okraj = 8, [X, Y] = PLOCHA;
  const p = modely.children.map(m => ({ m, k: kvadr(m) })).map(o => ({ ...o, w: o.k.max.x - o.k.min.x, h: o.k.max.y - o.k.min.y })).sort((a, b) => b.h - a.h);
  let x = 0, y = 0, radek = 0, sirka = 0;
  for (const o of p) {
    if (x > 0 && x + o.w > X - 2 * okraj) { x = 0; y += radek + mezera; radek = 0; }
    o.x = x; o.y = y; x += o.w + mezera; radek = Math.max(radek, o.h); sirka = Math.max(sirka, x - mezera);
  }
  const dx = (X - sirka) / 2, dy = (Y - y - radek) / 2;
  for (const o of p) { o.m.position.x += o.x + dx - o.k.min.x; o.m.position.y += o.y + dy - o.k.min.y; }
}
const vstup = $('#soubor');
$$('[data-vyber]').forEach(b => b.onclick = () => vstup.click());
async function otevri(soubory) {
  for (const s of soubory) {
    $('#zprava').textContent = `Načítám ${s.name}`;
    try {
      let posledni;
      for (const m of await nacti(s)) posledni = pridej(m.pozice, m.nazev);
      rozmisti();
      vyber(posledni);
      zmeneno();
      $('#zprava').textContent = '';
    } catch (e) { $('#zprava').textContent = e.message; break; }
  }
}
vstup.onchange = async () => { await otevri([...vstup.files]); vstup.value = ''; };
platno.addEventListener('dragover', e => e.preventDefault());
platno.addEventListener('drop', e => { e.preventDefault(); ukaz('priprava'); otevri([...e.dataTransfer.files]); });

function otoc(q) { vybrany.quaternion.premultiply(q); usad(vybrany); zmeneno(); }
$('#nastroje').onclick = e => {
  const n = e.target.dataset?.n;
  if (!n || !vybrany) return;
  if (n === 'plocha') { pokladej(!pokladam); obnov(); }
  else if (n === 'kopie') {
    const k = new THREE.Mesh(vybrany.geometry, vybrany.material.clone());
    k.name = vybrany.name; k.position.copy(vybrany.position); k.quaternion.copy(vybrany.quaternion); k.scale.copy(vybrany.scale);
    modely.add(k); rozmisti(); vyber(k); zmeneno();
  } else if (n === 'smazat') {
    const g = vybrany.geometry;
    modely.remove(vybrany);
    if (!modely.children.some(m => m.geometry === g)) g.dispose();
    vyber(null); zmeneno();
  } else otoc(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(+(n === 'x'), +(n === 'y'), +(n === 'z')), Math.PI / 2));
};
$('#meritko').onchange = e => {
  const h = parseFloat(e.target.value.replace(',', '.'));
  if (h > 0 && h <= 10000) { vybrany.scale.setScalar(h / 100); usad(vybrany); zmeneno(); }
  e.target.value = cislo(vybrany.scale.x * 100, 2);
};
$('#rozmistit').onclick = () => { rozmisti(); zmeneno(); };

// klepnutí vybírá, tažení vybraného modelu ho posouvá po podložce
const paprsek = new THREE.Raycaster(), rovina = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
let tah = null, dolu = null;
function zamer(e) {
  const b = r.domElement.getBoundingClientRect();
  paprsek.setFromCamera(new THREE.Vector2((e.clientX - b.left) / b.width * 2 - 1, 1 - (e.clientY - b.top) / b.height * 2), kamera);
}
r.domElement.addEventListener('pointerdown', e => {
  if (karta !== 'priprava') return;
  if (!e.isPrimary) { dolu = null; if (tah) { tah = null; ovl.enabled = true; } return; }
  dolu = [e.clientX, e.clientY];
  zamer(e);
  const z = !pokladam && vybrany && paprsek.intersectObjects(modely.children)[0];
  const b = z && z.object === vybrany && paprsek.ray.intersectPlane(rovina, new THREE.Vector3());
  if (b) { tah = { b, p: vybrany.position.clone(), hnul: false }; ovl.enabled = false; }
}, true);
addEventListener('pointermove', e => {
  if (!tah || !e.isPrimary || !dolu) return;
  if (!tah.hnul && Math.hypot(e.clientX - dolu[0], e.clientY - dolu[1]) < 6) return;
  tah.hnul = true;
  zamer(e);
  const b = paprsek.ray.intersectPlane(rovina, new THREE.Vector3());
  if (b) { vybrany.position.set(tah.p.x + b.x - tah.b.x, tah.p.y + b.y - tah.b.y, tah.p.z); kresli(); }
});
function konec(e) {
  if (!e.isPrimary) return;
  const klep = dolu && Math.hypot(e.clientX - dolu[0], e.clientY - dolu[1]) < 6, t = tah;
  dolu = tah = null; ovl.enabled = true;
  if (t?.hnul) return zmeneno();
  if (!klep || karta !== 'priprava' || e.type === 'pointercancel' || e.target !== r.domElement) return;
  zamer(e);
  const z = paprsek.intersectObjects(modely.children)[0];
  if (pokladam && z) {
    vyber(z.object);
    const n = z.face.normal.clone().transformDirection(z.object.matrixWorld);
    if (n.dot(paprsek.ray.direction) > 0) n.negate();
    otoc(new THREE.Quaternion().setFromUnitVectors(n, new THREE.Vector3(0, 0, -1)));
  } else vyber(z ? z.object : null);
}
addEventListener('pointerup', konec);
addEventListener('pointercancel', konec);

function doStl() {
  const pocet = modely.children.reduce((s, m) => s + m.geometry.getAttribute('position').count / 3, 0);
  const d = new DataView(new ArrayBuffer(84 + 50 * pocet)), v = new THREE.Vector3();
  d.setUint32(80, pocet, true);
  let o = 84;
  for (const m of modely.children) {
    m.updateMatrixWorld(true);
    const p = m.geometry.getAttribute('position');
    for (let i = 0; i < p.count; i += 3) {
      o += 12;
      for (let k = 0; k < 3; k++) {
        v.fromBufferAttribute(p, i + k).applyMatrix4(m.matrixWorld);
        d.setFloat32(o, v.x, true); d.setFloat32(o + 4, v.y, true); d.setFloat32(o + 8, v.z, true);
        o += 12;
      }
      o += 2;
    }
  }
  return d.buffer;
}

// ---------- volby a slicování ----------
const POLE = ['tryska', 'filament', 'proces', 'podlozka', 'vypln', 'steny', 'podpery', 'lem'];
const kratce = n => n.replace(/ @.*$/, '');
function napln(sel, polozky, hodnota) {
  sel.replaceChildren(...polozky.map(([v, t]) => new Option(t, v)));
  if (polozky.some(([v]) => v === hodnota)) sel.value = hodnota;
}
function podleTrysky(ulozene = {}) {
  const t = nabidka.trysky.find(x => x.mm === $('#tryska').value);
  napln($('#filament'), t.filament.map(n => [n, kratce(n)]), t.vychozi_filament);
  napln($('#proces'), t.process.map(n => [n, kratce(n).replace(/^(\d)\.(\d+)mm/, '$1,$2 mm')]), t.vychozi_process);
  if (t.filament.includes(ulozene.filament)) $('#filament').value = ulozene.filament;
  if (t.process.includes(ulozene.proces)) $('#proces').value = ulozene.proces;
}
function pripravVolby() {
  let u = {};
  try { u = JSON.parse(localStorage.volby || '{}'); } catch { /* poškozené uložené volby se ignorují */ }
  napln($('#tryska'), nabidka.trysky.map(t => [t.mm, t.mm.replace('.', ',') + ' mm']), u.tryska || '0.4');
  napln($('#podlozka'), nabidka.podlozky.map(p => [p, { 'Textured PEI Plate': 'Texturovaná PEI', 'High Temp Plate': 'Hladká PEI', 'Engineering Plate': 'Engineering', 'Supertack Plate': 'Cool Plate SuperTack' }[p] || p]), u.podlozka);
  for (const k of ['vypln', 'steny', 'podpery', 'lem']) $('#' + k).value = u[k] || '';
  podleTrysky(u);
}
for (const k of POLE) $('#' + k).addEventListener('change', () => {
  if (k === 'tryska') podleTrysky();
  localStorage.volby = JSON.stringify(Object.fromEntries(POLE.map(x => [x, $('#' + x).value])));
  zmeneno();
});
$('#slicovat').onclick = async () => {
  if (slicuje) { json(`uloha/${slicuje}/zrusit`, {}).catch(() => {}); return; }
  const volby = Object.fromEntries(POLE.map(k => [k, $('#' + k).value.trim()]));
  volby.vypln = volby.vypln === '' ? null : volby.vypln.replace('%', '').trim();
  volby.steny = volby.steny === '' ? null : volby.steny;
  volby.nazev = modely.children[0].name;
  const tl = $('#slicovat'), zpr = $('#zprava'), zacatek = Date.now(), podpis = modelPodpis();
  tl.disabled = true; zpr.textContent = 'Posílám model do počítače';
  try {
    let u = await api('slicovat?volby=' + encodeURIComponent(JSON.stringify(volby)), { method: 'POST', body: doStl() }).then(o => o.json());
    slicuje = u.id; tl.disabled = false; tl.textContent = 'Zrušit slicování';
    while (u.stav === 'slicuje') {
      zpr.textContent = `Slicuji, ${Math.round((Date.now() - zacatek) / 1000)} s`;
      await new Promise(f => setTimeout(f, 500));
      u = await json('uloha/' + u.id);
    }
    if (u.stav === 'chyba') throw new Error(u.chyba);
    if (podpis !== modelPodpis()) throw new Error('Během slicování se model nebo nastavení změnily. Naslicuj ho znovu.');
    zpr.textContent = 'Připravuji náhled vrstev';
    await nactiDrahy(u);
    uloha = u;
    $('[data-karta=vrstvy]').disabled = false;
    zpr.textContent = '';
    ukaz('vrstvy');
  } catch (e) { zpr.textContent = e.message; }
  slicuje = null; tl.textContent = 'Slicovat'; obnov();
};
const modelPodpis = () => JSON.stringify([modely.children.map(m => [m.uuid, ...m.matrixWorld.elements]), POLE.map(k => $('#' + k).value)]);

// ---------- náhled vrstev ----------
const NAZVY = { 'Outer wall': ['Vnější stěna', 0x6b82a0], 'Inner wall': ['Vnitřní stěna', 0xc7c5bf], 'Overhang wall': ['Převis', 0xf1f0ec], 'Top surface': ['Horní plocha', 0x9fb2cb], 'Bottom surface': ['Spodní plocha', 0x46597a], 'Internal solid infill': ['Plná výplň', 0x7e7b75], 'Sparse infill': ['Řídká výplň', 0x4d4b47], 'Bridge': ['Most', 0xe3dfd2], 'Support': ['Podpěry', 0x5f6b52], 'Support interface': ['Rozhraní podpěr', 0x8a9a78], 'Brim': ['Lem', 0x8f7f63], 'Skirt': ['Obrys', 0x8f7f63], 'Prime tower': ['Čisticí věž', 0x6d5f73], 'Gap infill': ['Výplň mezer', 0xa8a59d], 'Ironing': ['Žehlení', 0xb9c6d8], 'Ostatní': ['Ostatní', 0x66645f] };
let nahled = null;
function uklidDrahy() { drahy.children.forEach(o => { o.geometry.dispose(); o.material.dispose(); }); drahy.clear(); nahled = null; }
async function nactiDrahy(u) {
  const b = await api(`uloha/${u.id}/nahled`).then(o => o.arrayBuffer());
  const n = new DataView(b).getUint32(0, true), h = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, n)));
  uklidDrahy();
  const data = new Uint16Array(b, 4 + n), g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(data, 4), 3, 0));
  g.setAttribute('typ', new THREE.InterleavedBufferAttribute(g.getAttribute('position').data, 1, 3));
  const barvy = h.typy.map(t => new THREE.Color(NAZVY[t][1])), vid = h.typy.map(() => 1);
  const mat = new THREE.ShaderMaterial({
    uniforms: { barvy: { value: barvy }, vid: { value: vid }, vrch: { value: 0 } },
    vertexShader: `attribute float typ; uniform vec3 barvy[${barvy.length}]; uniform float vid[${barvy.length}]; uniform float vrch; varying vec3 b;
      void main(){ int t=int(typ+.5); vec3 p=position/200.; b=barvy[t]*(p.z>vrch-.001?1.25:mix(.45,.9,p.z/max(vrch,1.)));
      gl_Position=vid[t]>.5?projectionMatrix*modelViewMatrix*vec4(p,1.):vec4(2.,2.,2.,1.); }`,
    fragmentShader: 'varying vec3 b; void main(){ gl_FragColor=linearToOutputTexel(vec4(b,1.)); }',
  });
  const cary = new THREE.LineSegments(g, mat);
  cary.frustumCulled = false;
  drahy.add(cary);
  const jsou = new Set();
  for (let i = 3; i < data.length; i += 8) jsou.add(data[i]);
  nahled = { h, g, mat };
  $('#legenda').replaceChildren(...[...jsou].sort((a, b) => a - b).map(t => {
    const l = document.createElement('label'), c = document.createElement('input'), v = document.createElement('span');
    c.type = 'checkbox'; c.checked = true;
    c.onchange = () => { vid[t] = +c.checked; kresli(); };
    v.className = 'vz'; v.style.background = '#' + barvy[t].getHexString();
    l.append(c, v, NAZVY[h.typy[t]][0]);
    return l;
  }));
  const s = u.souhrn;
  radky($('#souhrn'), [['Doba tisku', doba(s.cas)], ['Filament', `${cislo(s.gramy)} g, ${cislo(s.metry, 2)} m`], ['Vrstev', s.vrstev], ['Materiál', kratce(u.filament)]]);
  $('#zpravaV').textContent = h.orezano ? 'Tisk je hodně velký, náhled ukazuje jen jeho spodní část. Soubor pro tiskárnu je celý.' : '';
  $('#vrstva').max = h.vysky.length; $('#vrstva').value = h.vysky.length;
  vrstva();
}
function vrstva() {
  if (!nahled) return;
  const i = +$('#vrstva').value, { h, g, mat } = nahled, konecV = h.zacatky[i] ?? h.vrcholu, od = $('#jenJedna').checked ? h.zacatky[i - 1] : 0;
  g.setDrawRange(od, konecV - od);
  mat.uniforms.vrch.value = h.vysky[i - 1];
  $('#vrstvaText').textContent = `Vrstva ${i} z ${h.vysky.length}, výška ${cislo(h.vysky[i - 1], 2)} mm`;
  kresli();
}
$('#vrstva').oninput = vrstva;
$('#jenJedna').onchange = vrstva;
$('#stahnout').onclick = async () => {
  try {
    const b = await api(`uloha/${uloha.id}/soubor`).then(o => o.blob()), a = document.createElement('a');
    a.href = URL.createObjectURL(b); a.download = uloha.nazev + '.gcode.3mf'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } catch (e) { $('#zpravaV').textContent = e.message; }
};

// ---------- karty ----------
function ukaz(k) {
  karta = k;
  $$('[data-karta]').forEach(b => b.setAttribute('aria-selected', b.dataset.karta === k));
  $$('[data-panel]').forEach(p => { p.hidden = p.dataset.panel !== k; });
  modely.visible = k !== 'vrstvy'; drahy.visible = k === 'vrstvy';
  obnov();
}
$$('[data-karta]').forEach(b => b.onclick = () => ukaz(b.dataset.karta));
function radky(dl, r) {
  dl.replaceChildren(...r.filter(([, h]) => h !== null && h !== undefined && h !== '').flatMap(([n, h]) => {
    const t = document.createElement('dt'), d = document.createElement('dd');
    t.textContent = n; d.textContent = h;
    return [t, d];
  }));
}

// ---------- tiskárna ----------
const STAVY = { IDLE: 'Připravena', PREPARE: 'Připravuje tisk', SLICING: 'Připravuje tisk', RUNNING: 'Tiskne', PAUSE: 'Pozastaveno', FINISH: 'Dotištěno', FAILED: 'Zastaveno nebo chyba' };
async function obnovStav() {
  try { stav = await json('stav'); } catch (e) { $('#stavRadek').textContent = e.message; return; }
  const t = stav.tiskarna, jede = t && ['RUNNING', 'PAUSE', 'PREPARE'].includes(t.stav);
  const popis = !t ? 'Tiskárna není nastavená' : t.chyba || STAVY[t.stav] || t.stav;
  $('#stavRadek').textContent = popis + (jede && t.procent != null ? `, ${t.procent} %` : '');
  radky($('#tStav'), !t ? [['Stav', popis]] : [
    ['Stav', popis],
    ...(jede ? [['Úloha', t.uloha], ['Hotovo', t.procent != null ? t.procent + ' %' : null], ['Zbývá', t.zbyva_min != null ? `${Math.floor(t.zbyva_min / 60)} h ${t.zbyva_min % 60} min` : null], ['Vrstva', t.vrstev ? `${t.vrstva} z ${t.vrstev}` : null]] : []),
    ['Tryska', t.tryska_c != null ? cislo(+t.tryska_c) + ' °C' : null], ['Podložka', t.podlozka_c != null ? cislo(+t.podlozka_c) + ' °C' : null],
    ['Kód chyby', t.chyba_tisku ? (+t.chyba_tisku).toString(16).toUpperCase().padStart(8, '0') : null],
  ]);
  $('#povely').hidden = !jede;
}
setInterval(() => { if (!document.hidden && !$('#dPin').open) obnovStav(); }, 3000);
$('#povely').onclick = async e => {
  const p = e.target.dataset?.povel;
  if (!p || (p === 'stop' && !confirm('Opravdu zastavit tisk? Nejde ho pak dokončit.'))) return;
  $('#zpravaT').textContent = 'Posílám povel';
  try { $('#zpravaT').textContent = (await json('povel/' + p, {})).potvrzeno ? 'Tiskárna povel přijala.' : 'Povel odešel, tiskárna ho zatím nepotvrdila.'; } catch (x) { $('#zpravaT').textContent = x.message; }
};
$$('[data-kamera]').forEach(b => b.onclick = async () => {
  const img = $('#' + b.dataset.kamera), z = b.dataset.kamera === 'obraz1' ? $('#zpravaT') : $('#zpravaD'), text = b.textContent;
  b.disabled = true; b.textContent = 'Načítám snímek'; z.textContent = '';
  try {
    const o = await api('kamera').then(x => x.blob());
    URL.revokeObjectURL(img.src); img.src = URL.createObjectURL(o); img.hidden = false;
  } catch (e) { z.textContent = e.message; }
  b.disabled = false; b.textContent = text;
});

$$('[data-zavri]').forEach(b => b.onclick = () => b.closest('dialog').close());
$('#otevriNastaveni').onclick = async () => {
  await obnovStav();
  if (!stav) return;
  $('#nIp').value = stav.ip; $('#nSerie').value = stav.serie; $('#nKod').value = '';
  $('#nKod').placeholder = stav.kod_ulozen ? 'uložený, vyplň jen při změně' : '';
  $('#nTisk').checked = stav.tisk_povolen; $('#zpravaN').textContent = '';
  $('#dNastaveni').showModal();
};
$('#nUloz').onclick = async () => {
  try {
    stav = await json('nastaveni', { ip: $('#nIp').value, serie: $('#nSerie').value, kod: $('#nKod').value, tisk_povolen: $('#nTisk').checked });
    $('#dNastaveni').close(); obnovStav();
  } catch (e) { $('#zpravaN').textContent = e.message; }
};

let odesilam = false;
const civka = () => $('#civky input:checked')?.value;
function obnovTisk() { $('#spustit').disabled = odesilam || !civka() || !$('#oPrazdna').checked; }
$('#kTisku').onclick = async () => {
  await obnovStav();
  const t = stav?.tiskarna;
  $('#oPrazdna').checked = $('#oPresto').checked = false;
  $('#radekPresto').hidden = $('#povelText').hidden = $('#obraz2').hidden = true;
  $('#zpravaD').textContent = !t ? 'Nejdřív v Nastavení vyplň údaje tiskárny.' : t.chyba || (stav.tisk_povolen ? '' : 'Režim nanečisto: nic se neodešle, jen uvidíš povel.');
  $('#spustit').textContent = stav?.tisk_povolen ? 'Spustit tisk' : 'Vyzkoušet nanečisto';
  radky($('#dSouhrn'), [['Model', uloha.nazev], ['Slicováno pro', `${uloha.material}, tryska ${uloha.tryska.replace('.', ',')} mm`], ['Doba tisku', doba(uloha.souhrn.cas)]]);
  const shoda = t?.civky.find(c => c.typ === uloha.material)?.id;
  $('#civky').replaceChildren(...(t?.civky || []).map(c => {
    const l = document.createElement('label'), i = document.createElement('input'), v = document.createElement('span');
    l.className = 'prepinac'; i.type = 'radio'; i.name = 'civka'; i.value = c.id; i.checked = c.id === shoda;
    v.className = 'vz'; v.style.background = /^#[0-9a-f]{6}$/i.test(c.barva) ? c.barva : 'none';
    l.append(i, v, `${c.nazev}: ${c.typ || 'materiál neznámý'}`);
    return l;
  }));
  obnovTisk();
  $('#dTisk').showModal();
};
$('#dTisk').addEventListener('change', obnovTisk);
$('#dTisk').addEventListener('close', () => { $('#oPrazdna').checked = $('#oPresto').checked = false; });
$('#spustit').onclick = async () => {
  odesilam = true; obnovTisk();
  const z = $('#zpravaD');
  z.textContent = 'Posílám soubor do tiskárny a čekám na potvrzení';
  try {
    const v = await json(`uloha/${uloha.id}/tisk`, { civka: civka(), podlozka_volna: $('#oPrazdna').checked, i_pres_to: $('#oPresto').checked, vyrovnani: $('#oVyrovnani').checked, prutok: $('#oPrutok').checked, casosber: $('#oCasosber').checked });
    if (v.nanecisto) {
      z.textContent = `Nic se neodeslalo. Kontroly před tiskem ${v.kontroly.replace('MATERIAL: ', '')}`;
      if (!/[.]$/.test(z.textContent)) z.textContent += '.';
      if (v.kontroly.includes('MATERIAL: ')) $('#radekPresto').hidden = false;
      $('#povelText').textContent = JSON.stringify(v.povel, null, 2); $('#povelText').hidden = false;
    } else { $('#dTisk').close(); ukaz('tisk'); $('#zpravaT').textContent = 'Tisk začal. První vrstvu zkontroluj kamerou.'; obnovStav(); }
  } catch (e) {
    if (e.message.startsWith('MATERIAL: ')) $('#radekPresto').hidden = false;
    z.textContent = e.message.replace('MATERIAL: ', '').replace(/^v /, 'V ');
  }
  odesilam = false; obnovTisk();
};

// ---------- start ----------
async function start() {
  nabidka = await json('nabidka');
  localStorage.pin = pin;
  if (location.hash) history.replaceState(null, '', location.pathname);
  pripravVolby(); obnov(); obnovStav();
}
postavStul(); obnov();
start().catch(e => { $('#zprava').textContent = e.message; });
