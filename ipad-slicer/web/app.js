import * as THREE from 'three';
import { OrbitControls } from '/OrbitControls.js';
import { nacti } from '/modely.js';
import { rozloz, precisluj } from '/malba.js';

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

// ---------- filamenty ----------
// Filament je objekt {nazev, barva}. Díly na něj odkazují přímo, číslo dostane až při slicování.
let filamenty = [];
const kratce = n => n.replace(/ @.*$/, '');
const tryska = () => nabidka.trysky.find(x => x.mm === $('#tryska').value);
function najdiProfil(nazev, kod, typ) {
  const f = tryska().filament;
  return (f.find(x => x.nazev === nazev) || (kod && f.find(x => x.kod === kod)) || (nazev && f.find(x => kratce(x.nazev) === kratce(nazev)))
    || (typ && (f.find(x => kratce(x.nazev) === 'Generic ' + typ) || f.find(x => x.typ === typ))) || f.find(x => x.nazev === tryska().vychozi_filament) || f[0]).nazev;
}
const typF = f => tryska().filament.find(x => x.nazev === f.nazev)?.typ;
function pouzite() {
  const s = new Set();
  for (const m of modely.children) for (const d of m.children) for (const st of d.userData.stavy) s.add(filamentStavu(d, st));
  return filamenty.filter(f => s.has(f));
}
const filamentStavu = (d, st) => (st && d.userData.mapa[st]) || d.userData.filament;
function tlacitko(text, akce, popis) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'tl'; b.textContent = text; b.onclick = akce;
  if (popis) b.setAttribute('aria-label', popis);
  return b;
}
function kresliFilamenty() {
  const uz = pouzite();
  $('#filamenty').replaceChildren(...filamenty.map((f, i) => {
    const r = document.createElement('div'), c = document.createElement('input'), s = document.createElement('select'), n = document.createElement('span');
    r.className = 'filament'; n.className = 'mono'; n.textContent = i + 1;
    c.type = 'color'; c.value = f.barva.toLowerCase(); c.setAttribute('aria-label', `Barva filamentu ${i + 1}`);
    c.oninput = () => { f.barva = c.value.toUpperCase(); obarvi(); };
    c.onchange = () => { ulozVolby(); zmeneno(); };
    napln(s, tryska().filament.map(x => [x.nazev, kratce(x.nazev)]), f.nazev);
    s.setAttribute('aria-label', `Materiál filamentu ${i + 1}`);
    s.onchange = () => { f.nazev = s.value; ulozVolby(); zmeneno(); };
    const x = tlacitko('×', () => { filamenty.splice(i, 1); ulozVolby(); zmeneno(); }, `Odebrat filament ${i + 1}`);
    x.disabled = filamenty.length < 2 || uz.includes(f);
    r.append(n, c, s, x);
    return r;
  }));
  $('#jednaBarva').hidden = uz.length < 2;
  $('#pridejFilament').disabled = filamenty.length >= nabidka.nejvic_filamentu;
  $('#barvy').replaceChildren(...filamenty.map((f, i) => {
    const b = tlacitko(i + 1, () => prirad(f), `Použít filament ${i + 1}`), v = document.createElement('span');
    v.className = 'vz'; v.style.background = f.barva; b.prepend(v);
    b.classList.toggle('zap', cilove().some(d => d.userData.filament === f));
    return b;
  }));
}
const cilove = () => !vybrany ? [] : $('#jenDil').checked && vybranyDil ? [vybranyDil] : vybrany.children;
function prirad(f) { for (const d of cilove()) d.userData.filament = f; prepocti(); }
function prepocti() { obarvi(); zmeneno(); }
$('#pridejFilament').onclick = () => {
  const palta = ['#F1F0EC', '#6B82A0', '#C12E1F', '#F4B400', '#00AE42', '#1B1B1D'];
  filamenty.push({ nazev: filamenty[0].nazev, barva: palta.find(b => !filamenty.some(f => f.barva === b)) || '#808080' });
  ulozVolby(); obnov();
};
$('#zAms').onclick = async () => {
  await obnovStav();
  const t = stav?.tiskarna, c = (t?.civky || []).filter(x => x.id !== 'ext');
  if (!c.length) { $('#zprava').textContent = !t ? 'Nejdřív v Nastavení vyplň údaje tiskárny.' : t.chyba || 'V AMS není žádný rozpoznaný filament.'; return; }
  $('#zprava').textContent = '';
  const uz = pouzite();
  filamenty = filamenty.filter(f => uz.includes(f));
  for (const x of c) {
    const f = { nazev: najdiProfil('', x.kod, x.typ), barva: x.barva.toUpperCase() };
    if (filamenty.length < nabidka.nejvic_filamentu && !filamenty.some(y => typF(y) === typF(f) && y.barva === f.barva)) filamenty.push(f);
  }
  ulozVolby(); zmeneno();
};
$('#jednaBarva').onclick = () => {
  if (!confirm('Vytisknout všechno prvním filamentem? Barvy modelů se zahodí.')) return;
  for (const m of modely.children) for (const d of m.children) { smazMalbu(d); d.userData.filament = filamenty[0]; }
  prepocti();
};

// ---------- modely ----------
// Model je skupina dílů. Díl drží původní síť (zdroj), malbu z 3MF a filament.
let vybrany = null, vybranyDil = null, pokladam = false;
const kvadr = m => { m.updateMatrixWorld(true); return new THREE.Box3().setFromObject(m, true); };
const usad = m => { m.position.z -= kvadr(m).min.z; };
function novyDil(zdroj, malba, nazev, filament, mapa) {
  const g = new THREE.BufferGeometry();
  let stavy = [0], stavTroj = null, body = zdroj;
  if (malba) {
    const b = [], st = [];
    malba.forEach((t, i) => {
      const v = [0, 3, 6].map(k => [zdroj[i * 9 + k], zdroj[i * 9 + k + 1], zdroj[i * 9 + k + 2]]);
      if (t) rozloz(t, v, (x, s) => { b.push(...x[0], ...x[1], ...x[2]); st.push(s); });
      else { b.push(...v[0], ...v[1], ...v[2]); st.push(0); }
    });
    body = new Float32Array(b); stavTroj = Uint8Array.from(st); stavy = [...new Set(st)];
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(body.length), 3));
  }
  g.setAttribute('position', new THREE.BufferAttribute(body, 3));
  g.computeVertexNormals();
  const d = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ roughness: .75, side: THREE.DoubleSide, vertexColors: !!malba }));
  d.name = nazev;
  d.userData = { zdroj, malba, stavy, stavTroj, filament, mapa: mapa || {} };
  return d;
}
function smazMalbu(d) {
  if (!d.userData.malba) return;
  const n = novyDil(d.userData.zdroj, null, d.name, d.userData.filament);
  uvolni(d);
  d.geometry = n.geometry; d.material = n.material; d.userData = n.userData;
}
// Geometrii sdílejí kopie, uvolní se až s poslední z nich.
function uvolni(d) {
  let n = 0;
  modely.traverse(o => { if (o.geometry === d.geometry) n++; });
  if (n <= 1) d.geometry.dispose();
  d.material.dispose();
}
function obarvi() {
  const c = new THREE.Color();
  for (const m of modely.children) for (const d of m.children) {
    const { stavTroj } = d.userData;
    if (stavTroj) {
      const a = d.geometry.getAttribute('color'), paleta = {};
      for (const s of d.userData.stavy) paleta[s] = c.set(filamentStavu(d, s).barva).toArray();
      stavTroj.forEach((s, i) => { for (let k = 0; k < 3; k++) a.array.set(paleta[s], i * 9 + k * 3); });
      a.needsUpdate = true;
      d.material.color.set(0xffffff);
    } else d.material.color.set(d.userData.filament.barva);
  }
  kresli();
}
function pridej(model, slot) {
  const m = new THREE.Group(), k = new THREE.Box3(), v = new THREE.Vector3();
  for (const d of model.dily) for (let i = 0; i < d.pozice.length; i += 3) k.expandByPoint(v.fromArray(d.pozice, i));
  const s = k.getCenter(new THREE.Vector3());
  m.name = model.nazev;
  for (const d of model.dily) {
    for (let i = 0; i < d.pozice.length; i += 3) { d.pozice[i] -= s.x; d.pozice[i + 1] -= s.y; d.pozice[i + 2] -= s.z; }
    const zaklad = slot(d.filament), mapa = {};
    const x = novyDil(d.pozice, d.malba, d.nazev, zaklad);
    for (const st of x.userData.stavy) if (st) mapa[st] = slot(st);
    x.userData.mapa = mapa;
    m.add(x);
  }
  m.position.set(PLOCHA[0] / 2, PLOCHA[1] / 2, 0);
  modely.add(m);
  usad(m);
  return m;
}
function vyber(m, dil = null) {
  vybrany = m; vybranyDil = dil || m?.children[0] || null;
  if (m) $('#meritko').value = cislo(m.scale.x * 100, 2);
  pokladej(false);
  obnov();
}
function pokladej(z) {
  pokladam = z;
  $('[data-n=plocha]').classList.toggle('zap', z);
}

// Čisticí věž: poloha jde do sliceru, velikost je odhad podle počtu filamentů.
const vez = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x3f4a5c, transparent: true, opacity: .55, roughness: 1 }));
const LEM_VEZE = 4;
let vezXY = null;
vez.visible = false;
scena.add(vez);
const stranaVeze = () => 20 + 5 * pouzite().length;
function vychoziVez() { const s = stranaVeze(); vezXY = [PLOCHA[0] - s - 15, PLOCHA[1] - s - 15]; }
function postavVez() {
  vez.visible = karta === 'priprava' && pouzite().length > 1;
  if (!vez.visible) return;
  if (!vezXY) vychoziVez();
  const s = stranaVeze(), vyska = Math.max(1, ...modely.children.map(m => m.userData.k.max.z)), nej = i => PLOCHA[i] - s - LEM_VEZE - 1;
  vezXY = vezXY.map((x, i) => Math.min(nej(i), Math.max(LEM_VEZE + 1, x)));
  vez.scale.set(s + 2 * LEM_VEZE, s + 2 * LEM_VEZE, vyska);
  vez.position.set(vezXY[0] + s / 2, vezXY[1] + s / 2, vyska / 2);
}
const kvadrVeze = () => new THREE.Box3().setFromObject(vez);

function problem() {
  for (const m of modely.children) {
    const k = m.userData.k;
    if (k.min.x < 0 || k.min.y < 0 || k.max.x > PLOCHA[0] || k.max.y > PLOCHA[1] || k.max.z > PLOCHA[2] + .01) return `${m.name} přesahuje tiskovou plochu.`;
  }
  return '';
}
function obnov() {
  const priprava = karta === 'priprava', n = modely.children.length;
  modely.children.forEach(m => {
    m.userData.k = kvadr(m);
    m.children.forEach(d => d.material.emissive.set(m === vybrany && (!$('#jenDil').checked || d === vybranyDil) ? 0x26364f : 0));
  });
  if (nabidka) { kresliFilamenty(); postavVez(); }
  $('#prazdno').hidden = !priprava || n > 0;
  $('#nastroje').hidden = !priprava || !vybrany;
  $('#posuvnik').hidden = karta !== 'vrstvy';
  const dilu = vybrany?.children.length || 0;
  $('#radekDil').hidden = $('[data-n=rozdelit]').hidden = dilu < 2;
  $('[data-n=malba]').hidden = !cilove().some(d => d.userData.malba);
  let t = '';
  if (priprava && vybrany) {
    const v = vybrany.userData.k.getSize(new THREE.Vector3());
    t = `${vybrany.name}${dilu > 1 ? `, dílů: ${dilu}` : ''}\n${cislo(v.x)} × ${cislo(v.y)} × ${cislo(v.z)} mm`;
    if (dilu > 1 && $('#jenDil').checked) t += `\nVybraný díl: ${vybranyDil.name}`;
    if (Math.max(v.x, v.y, v.z) < 3) t += '\nModel je velmi malý. Není v palcích nebo metrech?';
  }
  if (priprava && pokladam) t += '\nKlepni na plochu, která má ležet na podložce.';
  const p = problem();
  if (priprava && p) t += '\n' + p;
  if (vez.visible && modely.children.some(m => m.userData.k.intersectsBox(kvadrVeze()))) t += '\nČisticí věž překrývá model. Posuň ji prstem.';
  const typy = priprava && nabidka ? [...new Set(pouzite().map(typF))] : [];
  if (typy.length > 1) t += `\nRůzné materiály: ${typy.join(' + ')}. Nemusí spolu držet a chtějí jinou teplotu.`;
  $('#info').textContent = t.trim();
  if (!slicuje) $('#slicovat').disabled = !n || !!p || !nabidka;
  kresli();
}
function zmeneno() {
  if (uloha) { uloha = null; $('[data-karta=vrstvy]').disabled = true; uklidDrahy(); }
  obnov();
}
function rozmisti() {
  const mezera = 6, okraj = 8, X = PLOCHA[0];
  let Y = PLOCHA[1];
  const p = modely.children.map(m => ({ m, k: kvadr(m) })).map(o => ({ ...o, w: o.k.max.x - o.k.min.x, h: o.k.max.y - o.k.min.y })).sort((a, b) => b.h - a.h);
  let x = 0, y = 0, radek = 0, sirka = 0;
  for (const o of p) {
    if (x > 0 && x + o.w > X - 2 * okraj) { x = 0; y += radek + mezera; radek = 0; }
    o.x = x; o.y = y; x += o.w + mezera; radek = Math.max(radek, o.h); sirka = Math.max(sirka, x - mezera);
  }
  vezXY = null;
  if (pouzite().length > 1) {
    vychoziVez();
    const volno = vezXY[1] - LEM_VEZE - mezera; // modely před věž, pokud se tam vejdou
    if (y + radek <= volno) Y = volno;
  }
  const dx = (X - sirka) / 2, dy = (Y - y - radek) / 2;
  for (const o of p) { o.m.position.x += o.x + dx - o.k.min.x; o.m.position.y += o.y + dy - o.k.min.y; }
}
const vstup = $('#soubor');
$$('[data-vyber]').forEach(b => b.onclick = () => vstup.click());

// Barvy ze souboru převede na filamenty v seznamu. Stejná barva a materiál se použije znovu.
function prevodBarev(zdrojove) {
  const mapa = {};
  let prazdny = !modely.children.length;
  return c => {
    const z = zdrojove[c];
    if (!z) return filamenty[0];
    if (!mapa[c]) {
      const nazev = z.nazev ? najdiProfil(z.nazev) : filamenty[0].nazev;
      mapa[c] = filamenty.find(f => f.barva === z.barva && f.nazev === nazev);
      if (!mapa[c] && prazdny) { filamenty = []; }
      prazdny = false;
      if (!mapa[c] && filamenty.length < nabidka.nejvic_filamentu) filamenty.push(mapa[c] = { nazev, barva: z.barva });
      mapa[c] ||= nejblizsi(z.barva, filamenty);
    }
    return mapa[c];
  };
}
const rgb = b => [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16) || 0);
const rozdil = (a, b) => rgb(a).reduce((s, x, i) => s + (x - rgb(b)[i]) ** 2, 0);
const nejblizsi = (barva, seznam) => [...seznam].sort((a, b) => rozdil(a.barva, barva) - rozdil(b.barva, barva))[0];

async function otevri(soubory) {
  for (const s of soubory) {
    $('#zprava').textContent = `Načítám ${s.name}`;
    try {
      if (!nabidka) throw new Error('Nejdřív se připoj k počítači se slicerem.');
      const v = await nacti(s), slot = prevodBarev(v.filamenty);
      let posledni;
      for (const m of v.modely) posledni = pridej(m, slot);
      obarvi();
      rozmisti();
      vyber(posledni);
      zmeneno();
      ulozVolby();
      const n = pouzite().length;
      $('#zprava').textContent = n > 1 ? `Použité filamenty: ${n}. Barvy a materiály zkontroluj v seznamu nahoře.` : '';
    } catch (e) { $('#zprava').textContent = e.message; break; }
  }
}
vstup.onchange = async () => { await otevri([...vstup.files]); vstup.value = ''; };
platno.addEventListener('dragover', e => e.preventDefault());
platno.addEventListener('drop', e => { e.preventDefault(); ukaz('priprava'); otevri([...e.dataTransfer.files]); });

function kopieDilu(d) {
  const k = new THREE.Mesh(d.geometry, d.material.clone());
  k.name = d.name; k.userData = { ...d.userData, mapa: { ...d.userData.mapa } };
  // Barvy malby jsou v geometrii. Kopie má vlastní pole barev, aby šla přebarvit zvlášť.
  if (d.userData.malba) {
    k.geometry = new THREE.BufferGeometry();
    for (const [n, a] of Object.entries(d.geometry.attributes)) k.geometry.setAttribute(n, n === 'color' ? a.clone() : a);
  }
  return k;
}
function otoc(q) { vybrany.quaternion.premultiply(q); usad(vybrany); zmeneno(); }
$('#nastroje').onclick = e => {
  const n = e.target.dataset?.n;
  if (!n || !vybrany) return;
  if (n === 'plocha') { pokladej(!pokladam); obnov(); }
  else if (n === 'kopie') {
    const k = new THREE.Group();
    k.name = vybrany.name; k.position.copy(vybrany.position); k.quaternion.copy(vybrany.quaternion); k.scale.copy(vybrany.scale);
    k.add(...vybrany.children.map(kopieDilu));
    modely.add(k); rozmisti(); vyber(k); zmeneno();
  } else if (n === 'rozdelit') {
    const nove = vybrany.children.map(d => {
      // střed dílu se stane středem nového modelu, aby šel otáčet na místě
      const z = d.userData.zdroj.slice(), k = new THREE.Box3().setFromArray(z), s = k.getCenter(new THREE.Vector3());
      for (let i = 0; i < z.length; i += 3) { z[i] -= s.x; z[i + 1] -= s.y; z[i + 2] -= s.z; }
      const g = new THREE.Group();
      g.name = d.name; g.quaternion.copy(vybrany.quaternion); g.scale.copy(vybrany.scale);
      g.position.copy(s.multiply(vybrany.scale).applyQuaternion(vybrany.quaternion).add(vybrany.position));
      g.add(novyDil(z, d.userData.malba, d.name, d.userData.filament, d.userData.mapa));
      return g;
    });
    vybrany.children.forEach(uvolni);
    modely.remove(vybrany); modely.add(...nove);
    nove.forEach(usad); obarvi(); rozmisti(); vyber(nove[0]); zmeneno();
  } else if (n === 'malba') { cilove().forEach(smazMalbu); prepocti(); }
  else if (n === 'smazat') {
    vybrany.children.forEach(uvolni);
    modely.remove(vybrany); vyber(null); zmeneno();
  } else otoc(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(+(n === 'x'), +(n === 'y'), +(n === 'z')), Math.PI / 2));
};
$('#jenDil').onchange = obnov;
$('#meritko').onchange = e => {
  const h = parseFloat(e.target.value.replace(',', '.'));
  if (h > 0 && h <= 10000) { vybrany.scale.setScalar(h / 100); usad(vybrany); zmeneno(); }
  e.target.value = cislo(vybrany.scale.x * 100, 2);
};
$('#rozmistit').onclick = () => { rozmisti(); zmeneno(); };

// klepnutí vybírá, tažení vybraného modelu nebo věže je posouvá po podložce
const paprsek = new THREE.Raycaster(), rovina = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
let tah = null, dolu = null;
function zamer(e) {
  const b = r.domElement.getBoundingClientRect();
  paprsek.setFromCamera(new THREE.Vector2((e.clientX - b.left) / b.width * 2 - 1, 1 - (e.clientY - b.top) / b.height * 2), kamera);
}
const trefa = () => paprsek.intersectObjects(modely.children, true)[0];
r.domElement.addEventListener('pointerdown', e => {
  if (karta !== 'priprava') return;
  if (!e.isPrimary) { dolu = null; if (tah) { tah = null; ovl.enabled = true; } return; }
  dolu = [e.clientX, e.clientY];
  zamer(e);
  if (pokladam) return;
  const z = trefa(), v = vez.visible && paprsek.intersectObject(vez)[0];
  const co = v && (!z || v.distance < z.distance) ? vez : z && z.object.parent === vybrany ? vybrany : null;
  const b = co && paprsek.ray.intersectPlane(rovina, new THREE.Vector3());
  if (b) { tah = { co, b, p: co.position.clone(), v: vezXY?.slice(), hnul: false }; ovl.enabled = false; }
}, true);
addEventListener('pointermove', e => {
  if (!tah || !e.isPrimary || !dolu) return;
  if (!tah.hnul && Math.hypot(e.clientX - dolu[0], e.clientY - dolu[1]) < 6) return;
  tah.hnul = true;
  zamer(e);
  const b = paprsek.ray.intersectPlane(rovina, new THREE.Vector3());
  if (!b) return;
  if (tah.co === vez) { vezXY = [tah.v[0] + b.x - tah.b.x, tah.v[1] + b.y - tah.b.y]; postavVez(); }
  else tah.co.position.set(tah.p.x + b.x - tah.b.x, tah.p.y + b.y - tah.b.y, tah.p.z);
  kresli();
});
function konec(e) {
  if (!e.isPrimary) return;
  const klep = dolu && Math.hypot(e.clientX - dolu[0], e.clientY - dolu[1]) < 6, t = tah;
  dolu = tah = null; ovl.enabled = true;
  if (t?.hnul) return zmeneno();
  if (!klep || karta !== 'priprava' || e.type === 'pointercancel' || e.target !== r.domElement) return;
  zamer(e);
  const z = trefa();
  if (pokladam && z) {
    vyber(z.object.parent, z.object);
    const n = z.face.normal.clone().transformDirection(z.object.matrixWorld);
    if (n.dot(paprsek.ray.direction) > 0) n.negate();
    otoc(new THREE.Quaternion().setFromUnitVectors(n, new THREE.Vector3(0, 0, -1)));
  } else vyber(z ? z.object.parent : null, z?.object);
}
addEventListener('pointerup', konec);
addEventListener('pointercancel', konec);

// Tělo požadavku: délka JSON, JSON, pak pro každý díl STL a případně malba.
function doTela(volby) {
  const uz = pouzite(), cisloF = f => uz.indexOf(f) + 1, bloky = [], v = new THREE.Vector3();
  volby.filamenty = uz;
  volby.vez = uz.length > 1 ? vezXY : null;
  volby.dily = [];
  modely.children.forEach((m, mi) => m.children.forEach(d => {
    d.updateWorldMatrix(true, false);
    const { zdroj, malba, mapa, filament } = d.userData, n = zdroj.length / 9, w = new DataView(new ArrayBuffer(84 + 50 * n));
    w.setUint32(80, n, true);
    let o = 84;
    for (let i = 0; i < zdroj.length; i += 9) {
      o += 12;
      for (let k = 0; k < 9; k += 3) {
        v.fromArray(zdroj, i + k).applyMatrix4(d.matrixWorld);
        w.setFloat32(o, v.x, true); w.setFloat32(o + 4, v.y, true); w.setFloat32(o + 8, v.z, true);
        o += 12;
      }
      o += 2;
    }
    bloky.push(w.buffer);
    const text = malba && new TextEncoder().encode(malba.map(t => t && precisluj(t, s => cisloF(mapa[s] || filament))).join('\n'));
    if (text) bloky.push(text);
    // Díl celý překrytý malbou má základní filament, který se nikde netiskne. Číslo přesto musí platit.
    volby.dily.push({ trojuhelniku: n, objekt: mi + 1, filament: cisloF(filament) || 1, malba: text ? text.length : 0 });
  }));
  const j = new TextEncoder().encode(JSON.stringify(volby));
  return new Blob([Uint32Array.of(j.length), j, ...bloky]);
}

// ---------- volby a slicování ----------
const POLE = ['tryska', 'proces', 'podlozka', 'vypln', 'steny', 'podpery', 'lem'];
function napln(sel, polozky, hodnota) {
  sel.replaceChildren(...polozky.map(([v, t]) => new Option(t, v)));
  if (polozky.some(([v]) => v === hodnota)) sel.value = hodnota;
}
function podleTrysky(ulozene = {}) {
  const t = tryska();
  napln($('#proces'), t.process.map(n => [n, kratce(n).replace(/^(\d)\.(\d+)mm/, '$1,$2 mm')]), t.vychozi_process);
  if (t.process.includes(ulozene.proces)) $('#proces').value = ulozene.proces;
  for (const f of filamenty) f.nazev = najdiProfil(f.nazev);
}
function ulozVolby() {
  localStorage.volby = JSON.stringify({ ...Object.fromEntries(POLE.map(x => [x, $('#' + x).value])), filamenty });
}
function pripravVolby() {
  let u = {};
  try { u = JSON.parse(localStorage.volby || '{}'); } catch { /* poškozené uložené volby se ignorují */ }
  napln($('#tryska'), nabidka.trysky.map(t => [t.mm, t.mm.replace('.', ',') + ' mm']), u.tryska || '0.4');
  napln($('#podlozka'), nabidka.podlozky.map(p => [p, { 'Textured PEI Plate': 'Texturovaná PEI', 'High Temp Plate': 'Hladká PEI', 'Engineering Plate': 'Engineering', 'Supertack Plate': 'Cool Plate SuperTack' }[p] || p]), u.podlozka);
  for (const k of ['vypln', 'steny', 'podpery', 'lem']) $('#' + k).value = u[k] || '';
  if (!modely.children.length) {
    filamenty = (Array.isArray(u.filamenty) ? u.filamenty : []).filter(f => /^#[0-9A-F]{6}$/.test(f?.barva)).slice(0, nabidka.nejvic_filamentu)
      .map(f => ({ nazev: String(f.nazev), barva: f.barva }));
    if (!filamenty.length) filamenty = [{ nazev: '', barva: '#C7C5BF' }];
  }
  podleTrysky(u);
}
for (const k of POLE) $('#' + k).addEventListener('change', () => {
  if (k === 'tryska') podleTrysky();
  ulozVolby();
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
    let u = await api('slicovat', { method: 'POST', body: doTela(volby) }).then(o => o.json());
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
const modelPodpis = () => JSON.stringify([modely.children.map(m => [m.uuid, ...m.matrixWorld.elements, m.children.map(d => [d.geometry.uuid, filamenty.indexOf(d.userData.filament)])]), filamenty, pouzite().length > 1 && vezXY, POLE.map(k => $('#' + k).value)]);

// ---------- náhled vrstev ----------
const NAZVY = { 'Outer wall': ['Vnější stěna', 0x6b82a0], 'Inner wall': ['Vnitřní stěna', 0xc7c5bf], 'Overhang wall': ['Převis', 0xf1f0ec], 'Top surface': ['Horní plocha', 0x9fb2cb], 'Bottom surface': ['Spodní plocha', 0x46597a], 'Internal solid infill': ['Plná výplň', 0x7e7b75], 'Sparse infill': ['Řídká výplň', 0x4d4b47], 'Bridge': ['Most', 0xe3dfd2], 'Support': ['Podpěry', 0x5f6b52], 'Support interface': ['Rozhraní podpěr', 0x8a9a78], 'Brim': ['Lem', 0x8f7f63], 'Skirt': ['Obrys', 0x8f7f63], 'Prime tower': ['Čisticí věž', 0x6d5f73], 'Gap infill': ['Výplň mezer', 0xa8a59d], 'Ironing': ['Žehlení', 0xb9c6d8], 'Floating vertical shell': ['Svislá skořepina', 0x8d8a84], 'Ostatní': ['Ostatní', 0x66645f] };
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
  // velmi tmavý filament by na tmavém pozadí nebyl vidět, v náhledu se proto zesvětlí
  const fil = Array.from({ length: 16 }, (_, i) => new THREE.Color(u.filamenty[i]?.barva || '#808080').lerp(new THREE.Color(0xffffff), .08));
  const mat = new THREE.ShaderMaterial({
    uniforms: { barvy: { value: barvy }, vid: { value: vid }, vrch: { value: 0 }, fil: { value: fil }, podleF: { value: 0 } },
    vertexShader: `attribute float typ; uniform vec3 barvy[${barvy.length}]; uniform float vid[${barvy.length}]; uniform float vrch; uniform vec3 fil[16]; uniform float podleF; varying vec3 b;
      void main(){ int k=int(typ+.5); int f=k/32; int t=k-32*f; vec3 p=position/200.; b=(podleF>.5?fil[f]:barvy[t])*(p.z>vrch-.001?1.25:mix(.45,.9,p.z/max(vrch,1.)));
      gl_Position=vid[t]>.5?projectionMatrix*modelViewMatrix*vec4(p,1.):vec4(2.,2.,2.,1.); }`,
    fragmentShader: 'varying vec3 b; void main(){ gl_FragColor=linearToOutputTexel(vec4(b,1.)); }',
  });
  const cary = new THREE.LineSegments(g, mat);
  cary.frustumCulled = false;
  drahy.add(cary);
  const jsou = new Set();
  for (let i = 3; i < data.length; i += 8) jsou.add(data[i] % 32);
  nahled = { h, g, mat };
  $('#legenda').replaceChildren(...[...jsou].sort((a, b) => a - b).map(t => {
    const l = document.createElement('label'), c = document.createElement('input'), v = document.createElement('span');
    c.type = 'checkbox'; c.checked = true;
    c.onchange = () => { vid[t] = +c.checked; kresli(); };
    v.className = 'vz'; v.style.background = '#' + barvy[t].getHexString();
    l.append(c, v, NAZVY[h.typy[t]][0]);
    return l;
  }));
  const s = u.souhrn, vic = u.filamenty.length > 1;
  $('#radekBarvy').hidden = !vic;
  $('#barvyVrstev').value = vic ? 'f' : 't';
  prepniBarvy();
  radky($('#souhrn'), [['Doba tisku', doba(s.cas)], ['Filament', `${cislo(s.gramy)} g, ${cislo(s.metry, 2)} m`], ['Vrstev', s.vrstev],
    ...u.filamenty.map((f, i) => [`${vic ? i + 1 + '. ' : ''}${kratce(f.nazev)}`, s.filamenty[i + 1] ? cislo(s.filamenty[i + 1].celkem) + ' g' : 'nepoužije se']),
    ...(vic ? [['Výměn filamentu', s.vymen], ['Z toho odpad a věž', cislo(Object.values(s.filamenty).reduce((x, f) => x + f.celkem - f.model, 0)) + ' g']] : [])]);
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
function prepniBarvy() { if (nahled) { nahled.mat.uniforms.podleF.value = +($('#barvyVrstev').value === 'f'); kresli(); } }
$('#barvyVrstev').onchange = prepniBarvy;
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
const civky = () => $$('#civky select').map(s => s.value);
function obnovTisk() {
  $('#spustit').disabled = odesilam || !civky().length || civky().includes('') || !$('#oPrazdna').checked;
  $$('#civky select').forEach(s => { s.previousElementSibling.style.background = s.selectedOptions[0]?.dataset.barva || 'none'; });
}
// Ke každému filamentu najde cívku stejného materiálu. Páry se berou od nejpodobnější barvy,
// stejná cívka se použije dvakrát, jen když už jiná vhodná nezbývá.
function navrhniCivky(filamentyU, vse) {
  const ven = filamentyU.map(() => ''), uz = new Set();
  const pary = filamentyU.flatMap((f, i) => vse.filter(c => c.typ === f.typ).map(c => ({ i, id: c.id, d: rozdil(f.barva, c.barva) }))).sort((a, b) => a.d - b.d);
  for (const p of pary) if (!ven[p.i] && !uz.has(p.id)) { ven[p.i] = p.id; uz.add(p.id); }
  for (const p of pary) ven[p.i] ||= p.id;
  return ven;
}
$('#kTisku').onclick = async () => {
  await obnovStav();
  const t = stav?.tiskarna;
  $('#oPrazdna').checked = $('#oPresto').checked = false;
  $('#radekPresto').hidden = $('#povelText').hidden = $('#obraz2').hidden = true;
  $('#zpravaD').textContent = !t ? 'Nejdřív v Nastavení vyplň údaje tiskárny.' : t.chyba || (stav.tisk_povolen ? '' : 'Režim nanečisto: nic se neodešle, jen uvidíš povel.');
  $('#spustit').textContent = stav?.tisk_povolen ? 'Spustit tisk' : 'Vyzkoušet nanečisto';
  radky($('#dSouhrn'), [['Model', uloha.nazev], ['Slicováno pro', `${[...new Set(uloha.filamenty.map(f => f.typ))].join(' + ')}, tryska ${uloha.tryska.replace('.', ',')} mm`], ['Doba tisku', doba(uloha.souhrn.cas)]]);
  const vse = (t?.civky || []).filter(c => uloha.filamenty.length === 1 || c.id !== 'ext'), navrh = navrhniCivky(uloha.filamenty, vse);
  $('#civky').replaceChildren(...uloha.filamenty.map((f, i) => {
    const l = document.createElement('label'), z = document.createElement('span'), n = document.createElement('span'), c = document.createElement('span'), s = document.createElement('select');
    l.className = 'civka'; z.className = c.className = 'vz'; z.style.background = f.barva;
    n.textContent = kratce(f.nazev);
    napln(s, [['', 'Vyber cívku'], ...vse.map(x => [x.id, `${x.nazev}: ${x.typ || 'neznámý'}`])], navrh[i]);
    [...s.options].forEach((o, k) => { if (k) o.dataset.barva = /^#[0-9a-f]{6}$/i.test(vse[k - 1].barva) ? vse[k - 1].barva : ''; });
    l.append(z, n, c, s);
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
    const v = await json(`uloha/${uloha.id}/tisk`, { civky: civky(), podlozka_volna: $('#oPrazdna').checked, i_pres_to: $('#oPresto').checked, vyrovnani: $('#oVyrovnani').checked, prutok: $('#oPrutok').checked, casosber: $('#oCasosber').checked });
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
