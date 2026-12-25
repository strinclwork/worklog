// Načtení STL, OBJ a 3MF. Výsledek: [{nazev, pozice: Float32Array trojúhelníků v mm}]
import { STLLoader } from '/STLLoader.js';
import { OBJLoader } from '/OBJLoader.js';
import { Matrix4, Vector3 } from 'three';

export async function nacti(soubor) {
  const data = await soubor.arrayBuffer();
  const [, nazev, pripona] = soubor.name.match(/^(.*?)(?:\.([^.]+))?$/);
  switch ((pripona || '').toLowerCase()) {
    case 'stl': {
      const g = new STLLoader().parse(data);
      return overit([{ nazev, pozice: g.getAttribute('position').array }]);
    }
    case 'obj': {
      const casti = [];
      new OBJLoader().parse(new TextDecoder().decode(data)).traverse(o => {
        if (o.isMesh) casti.push(o.geometry.toNonIndexed().getAttribute('position').array);
      });
      return overit([{ nazev, pozice: spoj(casti) }]);
    }
    case '3mf': return overit(await nacti3mf(data, nazev));
    default: throw new Error(`Formát ${pripona ? '.' + pripona : ''} neumím. Použij STL, 3MF nebo OBJ.`);
  }
}

function overit(modely) {
  const ok = modely.filter(m => m.pozice.length >= 9);
  if (!ok.length) throw new Error('V souboru není žádný model.');
  for (const m of ok) for (const h of m.pozice) if (!Number.isFinite(h)) throw new Error('Model obsahuje neplatné souřadnice.');
  return ok;
}

function spoj(casti) {
  const v = new Float32Array(casti.reduce((s, c) => s + c.length, 0));
  let i = 0;
  for (const c of casti) { v.set(c, i); i += c.length; }
  return v;
}

async function rozbal(buffer) {
  const d = new DataView(buffer), b = new Uint8Array(buffer);
  let k = b.length - 22;
  while (k >= 0 && d.getUint32(k, true) !== 0x06054b50) k--;
  if (k < 0) throw new Error('Soubor 3MF je poškozený.');
  const n = d.getUint16(k + 10, true), polozky = new Map();
  let p = d.getUint32(k + 16, true);
  for (let i = 0; i < n; i++) {
    const metoda = d.getUint16(p + 10, true), delka = d.getUint32(p + 20, true);
    const ln = d.getUint16(p + 28, true), le = d.getUint16(p + 30, true), lk = d.getUint16(p + 32, true);
    const zac = d.getUint32(p + 42, true);
    const jm = new TextDecoder().decode(b.subarray(p + 46, p + 46 + ln));
    polozky.set(jm.replace(/^\//, ''), { metoda, delka, zac });
    p += 46 + ln + le + lk;
  }
  return async jm => {
    const e = polozky.get(jm.replace(/^\//, ''));
    if (!e) return null;
    const od = e.zac + 30 + d.getUint16(e.zac + 26, true) + d.getUint16(e.zac + 28, true);
    const cast = b.subarray(od, od + e.delka);
    if (e.metoda === 0) return new TextDecoder().decode(cast);
    return new Response(new Blob([cast]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  };
}

const JEDNOTKY = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
const deti = (e, jm) => [...e.children].filter(x => x.localName === jm);
const matice = t => {
  const m = new Matrix4();
  if (t) {
    const a = t.trim().split(/\s+/).map(Number);
    m.set(a[0], a[3], a[6], a[9], a[1], a[4], a[7], a[10], a[2], a[5], a[8], a[11], 0, 0, 0, 1);
  }
  return m;
};
const cestaZ = e => [...e.attributes].find(a => a.localName === 'path')?.value.replace(/^\//, '');

async function nacti3mf(buffer, nazev) {
  const cti = await rozbal(buffer);
  const xml = t => new DOMParser().parseFromString(t, 'application/xml');
  const vztahy = await cti('_rels/.rels');
  let hlavni = '3D/3dmodel.model';
  if (vztahy) {
    const r = [...xml(vztahy).getElementsByTagName('Relationship')].find(x => x.getAttribute('Type')?.endsWith('/3dmodel'));
    if (r) hlavni = r.getAttribute('Target').replace(/^\//, '');
  }
  // Bambu ukládá i modifikátory a blokátory podpěr. Nejsou to tisknutelné díly.
  const vynech = new Set(), jmena = new Map();
  const cfg = await cti('Metadata/model_settings.config');
  if (cfg) for (const o of xml(cfg).getElementsByTagName('object')) {
    const jm = deti(o, 'metadata').find(m => m.getAttribute('key') === 'name');
    if (jm) jmena.set(o.getAttribute('id'), jm.getAttribute('value'));
    for (const c of deti(o, 'part')) {
      const typ = c.getAttribute('subtype');
      if (typ && typ !== 'normal_part') vynech.add(o.getAttribute('id') + '/' + c.getAttribute('id'));
    }
  }
  const dokumenty = new Map();
  async function dokument(cesta) {
    if (!dokumenty.has(cesta)) {
      const t = await cti(cesta);
      if (t === null) throw new Error('Soubor 3MF není úplný.');
      const koren = xml(t).documentElement, objekty = new Map();
      for (const r of deti(koren, 'resources')) for (const o of deti(r, 'object')) objekty.set(o.getAttribute('id'), o);
      dokumenty.set(cesta, { koren, objekty });
    }
    return dokumenty.get(cesta);
  }
  async function sit(cesta, id, m, hloubka = 0) {
    if (hloubka > 10) throw new Error('Soubor 3MF je poškozený.');
    const o = (await dokument(cesta)).objekty.get(id), casti = [];
    if (!o) return casti;
    for (const s of deti(o, 'mesh')) {
      const v = deti(deti(s, 'vertices')[0], 'vertex'), t = deti(deti(s, 'triangles')[0], 'triangle');
      const b = new Float32Array(v.length * 3), p = new Vector3();
      v.forEach((e, i) => {
        p.set(+e.getAttribute('x'), +e.getAttribute('y'), +e.getAttribute('z')).applyMatrix4(m).toArray(b, i * 3);
      });
      const zrcadlo = m.determinant() < 0, ven = new Float32Array(t.length * 9);
      t.forEach((e, i) => {
        const r = ['v1', 'v2', 'v3'].map(k => +e.getAttribute(k));
        if (zrcadlo) r.reverse();
        r.forEach((x, k) => ven.set(b.subarray(x * 3, x * 3 + 3), i * 9 + k * 3));
      });
      casti.push(ven);
    }
    for (const s of deti(o, 'components')) for (const c of deti(s, 'component')) {
      const cid = c.getAttribute('objectid');
      if (hloubka === 0 && vynech.has(id + '/' + cid)) continue;
      casti.push(...await sit(cestaZ(c) || cesta, cid, m.clone().multiply(matice(c.getAttribute('transform'))), hloubka + 1));
    }
    return casti;
  }
  const { koren } = await dokument(hlavni);
  const j = JEDNOTKY[koren.getAttribute('unit') || 'millimeter'] || 1, ven = [];
  for (const b of deti(koren, 'build')) for (const it of deti(b, 'item')) {
    if (it.getAttribute('printable') === '0') continue;
    const id = it.getAttribute('objectid');
    const m = new Matrix4().makeScale(j, j, j).multiply(matice(it.getAttribute('transform')));
    ven.push({ nazev: (jmena.get(id) || nazev).replace(/\.(stl|3mf|obj|step|stp)$/i, ''), pozice: spoj(await sit(cestaZ(it) || hlavni, id, m)) });
  }
  return ven;
}
