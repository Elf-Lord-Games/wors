/*
 * The third-party libraries the office apps use, all permissively licensed and
 * vendored in apps/office/vendor/ next to their LICENSE files.
 *
 * They run inside the app's QuickJS VM like the rest of the app, but they're
 * not bundled into it: each one is fetched and evaluated the first time it's
 * needed (opening a .docx loads mammoth, saving one loads docx), so an app
 * starts with only its own code. They get pure-JS TextEncoder/TextDecoder, so
 * whole documents never cross the bridge to the browser byte by byte.
 */
import { TextEncoder, TextDecoder } from './textcodec.js';

export const LIBS = {
  XLSX: { file: 'xlsx.core.min.js', license: 'Apache-2.0', name: 'SheetJS Community Edition 0.20.3' },
  mammoth: { file: 'mammoth.browser.min.js', license: 'BSD-2-Clause', name: 'mammoth 1.13.1' },
  docx: { file: 'docx.min.js', license: 'MIT', name: 'docx 9.16.2' },
  JSZip: { file: 'jszip.min.js', license: 'MIT', name: 'JSZip 3.10.2' },
  PptxGenJS: { file: 'pptxgen.min.js', license: 'MIT', name: 'PptxGenJS 4.0.1', needs: ['JSZip'] },
};

/**
 * Evaluate a library's source and return what it defines. The source sees
 * our TextEncoder/TextDecoder; a UMD library also lands on globalThis.
 */
export function evaluateLib(source, global) {
  // Indirect eval: global scope, no access to this module's variables.
  const factory = (0, eval)(`(function (TextEncoder, TextDecoder) {\n${source}\n;return typeof ${global} !== 'undefined' ? ${global} : globalThis[${JSON.stringify(global)}];\n})`);
  const lib = factory.call(globalThis, TextEncoder, TextDecoder);
  if (!lib) throw new Error(`${global} did not load`);
  globalThis[global] = lib;
  return lib;
}

const loading = {};
/** Load a library by its global name, once. `fetchText(file)` gets a vendor file's source. */
export function loadLib(global, fetchText) {
  if (globalThis[global] && !loading[global]) return Promise.resolve(globalThis[global]);
  loading[global] ||= (async () => {
    const lib = LIBS[global];
    if (!lib) throw new Error(`unknown library ${global}`);
    for (const dep of lib.needs || []) await loadLib(dep, fetchText);
    return evaluateLib(await fetchText(lib.file), global);
  })().catch((e) => { delete loading[global]; throw e; });
  return loading[global];
}
