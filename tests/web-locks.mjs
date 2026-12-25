// Node 20 does not expose Edge's Web Locks API. Serialize the test extension's
// settings operations in that environment, including simultaneous site saves.
if (!globalThis.navigator?.locks) {
  const navigator = globalThis.navigator ?? (globalThis.navigator = {});
  let ready = Promise.resolve();
  navigator.locks = {
    request(_name, fn) {
      const result = ready.then(fn);
      ready = result.catch(() => {});
      return result;
    }
  };
}
