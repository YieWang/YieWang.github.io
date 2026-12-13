// Run: node --test tests/image-preloading.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const pending = new Map();
const started = [];
const decoded = [];
let onLoad, onVisible;
class Image {
  #src = '';
  #loading = 'lazy';
  #listeners = { load: [], error: [] };
  complete = false;
  naturalWidth = 0;
  fetchPriority = 'auto';
  get src() { return this.#src; }
  set src(value) { this.#src = value; this.#start(); }
  get loading() { return this.#loading; }
  set loading(value) { this.#loading = value; this.#start(); }
  // A lazy image downloads once it has a source and becomes eager.
  #start() {
    if (!this.#src || this.#loading !== 'eager' || started.includes(this)) return;
    started.push(this);
    pending.set(this.#src, this);
  }
  settle(failed) {
    this.complete = true;
    this.naturalWidth = failed ? 0 : 10;
    for (const listener of this.#listeners[failed ? 'error' : 'load']) listener();
  }
  getAttribute() { return this.#src; }
  closest() { return null; }
  addEventListener(type, listener) { this.#listeners[type].push(listener); }
  async decode() {
    decoded.push(this.#src);
    if (!this.complete) await new Promise(resolve => {
      this.#listeners.load.push(resolve);
      this.#listeners.error.push(resolve);
    });
    if (!this.naturalWidth) throw Error('broken image');
  }
}
const context = vm.createContext({
  exports: {}, Image, innerWidth: 390, innerHeight: 844,
  document: { readyState: 'loading' },
  window: { addEventListener: (_, callback) => { onLoad = callback; } },
  IntersectionObserver: class {
    constructor(callback) { onVisible = callback; }
    observe() {}
    unobserve() {}
  },
});
vm.runInContext(ts.transpile(readFileSync(new URL('../src/lib/preload-images.ts', import.meta.url), 'utf8'), {
  module: ts.ModuleKind.CommonJS,
  target: ts.ScriptTarget.ES2022,
}), context);
const { preloadImages, prioritizeImage } = context.exports;
const flush = () => new Promise(resolve => setImmediate(resolve));
const finish = async (url, failed = false) => {
  const image = pending.get(url);
  pending.delete(url);
  image.settle(failed);
  await flush();
};
const hero = new Image();
hero.src = 'hero';
const last = new Image();
last.src = 'last';
preloadImages([hero]);
preloadImages(Array.from({ length: 10 }, (_, i) => `background-${i}`));
preloadImages([last, 'background-0']);
void onLoad();
await flush();
assert.equal(started.length, 0, 'Wait for actual visibility, including ancestor clipping');
onVisible([{ target: hero, isIntersecting: true }]);
assert.equal(started.length, 1, 'Only the visible image starts before it finishes loading');
assert.equal(hero.fetchPriority, 'high');
await flush();
assert.equal(started.length, 1, 'window.load must still wait for the visible image');
await finish('hero');
assert.equal(pending.size, 11, 'Release every remaining image after the first screen is ready');
assert.ok(started.slice(1).every(image => image.fetchPriority === 'low'));
assert.deepEqual(decoded, ['hero'], 'Background images download without being decoded');

onVisible([{ target: last, isIntersecting: true }]);
assert.equal(last.fetchPriority, 'high');
assert.ok(pending.has('last'), 'Scrolling promotes the existing background request');
await finish('background-0', true);
assert.equal(pending.size, 10, 'A failed image does not stop other downloads');
await finish('last');

const beforePromotion = started.length;
void prioritizeImage('background-1');
assert.equal(started.length, beforePromotion, 'Promoting an active URL reuses its request');
assert.equal(started.find(image => image.src === 'background-1').fetchPriority, 'high');
await finish('background-1');
assert.deepEqual(decoded, ['hero', 'last', 'background-1'], 'Visible and selected images are decoded');
assert.equal(await prioritizeImage('background-0'), false, 'A broken image is reported to the caller');
assert.equal(await prioritizeImage('background-1'), true);
assert.equal(decoded.filter(url => url === 'background-1').length, 1, 'An image is decoded once');
void prioritizeImage('selected');
assert.equal(started.at(-1).src, 'selected', 'A selected photo starts immediately');
assert.equal(started.at(-1).fetchPriority, 'high');
await finish('selected');
while (pending.size) {
  await finish(pending.keys().next().value);
}
assert.equal(decoded.length, 5, 'Finishing the background downloads decodes nothing more');
assert.equal(new Set(started.map(image => image.src)).size, 13);
assert.equal(started.length, 13, 'Repeated URLs are downloaded once');
assert.equal(last.loading, 'eager');
console.log('Image loading: first screen first, unrestricted background loading, priority, deduplication, on-demand decoding and failures passed');
