import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';

let manifoldPromise = null;

export function loadManifold() {
  if (!manifoldPromise) {
    manifoldPromise = Module({
      locateFile: () => wasmUrl,
    }).then((wasm) => {
      wasm.setup();
      return wasm;
    });
  }
  return manifoldPromise;
}
