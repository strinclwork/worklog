// Převod STEP na trojúhelníky (OpenCascade, běží přímo v iPadu mimo hlavní vlákno).
importScripts('/occt/occt-import-js.js');
onmessage = async e => {
  try {
    const occt = await occtimportjs({ locateFile: j => '/occt/' + j });
    const v = occt.ReadStepFile(new Uint8Array(e.data), {
      linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2,
    });
    if (!v.success) throw new Error('STEP se nepodařilo přečíst.');
    postMessage({ meshe: v.meshes.map(m => ({ nazev: m.name, barva: m.color, body: m.attributes.position.array, index: m.index.array })) });
  } catch (ch) {
    postMessage({ chyba: ch.message?.startsWith('STEP') ? ch.message : 'STEP se nepodařilo převést. Model je možná moc velký na paměť iPadu.' });
  }
};
