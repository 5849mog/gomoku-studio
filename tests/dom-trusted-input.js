// JSDOM cannot create trusted browser events. This helper is only used by
// unit tests; the browser checks exercise actual unmodified DOM events.
export function trustedInputFixture(dom) {
  const trusted = new WeakSet(), pending = [];
  const prototype = dom.window.EventTarget.prototype, add = prototype.addEventListener;
  prototype.addEventListener = function(type, listener, options) {
    if (typeof listener !== 'function') return add.call(this, type, listener, options);
    return add.call(this, type, function(event) {
      if (!trusted.has(event)) return listener.call(this, event);
      const wrapped = new Proxy(event, { get(target, key) {
        if (key === 'isTrusted') return true;
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
      const result = listener.call(this, wrapped);
      if (result && typeof result.then === 'function') pending.push(result);
      return result;
    }, options);
  };
  return {
    dispatch(node, type = 'click') {
      const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
      trusted.add(event); node.dispatchEvent(event);
      return Promise.all(pending.splice(0));
    },
    files(node, files) { Object.defineProperty(node, 'files', { configurable: true, value: files }); }
  };
}
