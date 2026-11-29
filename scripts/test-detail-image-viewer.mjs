import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const styleStart = html.indexOf(".detail-image-fullscreen{");
const styleEnd = html.indexOf("/* iPhone-style product color swatches. */", styleStart);
assert.ok(styleStart > 0 && styleEnd > styleStart, "the fullscreen viewer has a dedicated style block");
const viewerCss = html.slice(styleStart, styleEnd);
assert.match(viewerCss, /position:fixed;inset:0;width:100vw;height:100vh;height:100dvh/);
assert.match(viewerCss, /background:#000/);
assert.match(viewerCss, /max-width:100%;max-height:100%;object-fit:contain/);
assert.match(viewerCss, /env\(safe-area-inset-top/);
assert.match(viewerCss, /env\(safe-area-inset-right/);
assert.match(viewerCss, /env\(safe-area-inset-bottom/);
assert.match(viewerCss, /prefers-reduced-motion:reduce/);
assert.doesNotMatch(viewerCss, /detail-fullscreen-backdrop|detail-fullscreen-dots/);

const viewerMarkup = html.match(/<div id="detailImageFullscreen"[\s\S]*?<\/div>\s*<\/div>/)?.[0] || "";
assert.ok(viewerMarkup, "the full-screen image viewer is present");
assert.match(viewerMarkup, /id="detailFullscreenTrack"/);
assert.match(viewerMarkup, /id="detailFullscreenCounter"/);
assert.match(viewerMarkup, /detail-fullscreen-close/);
assert.doesNotMatch(viewerMarkup, /detailFullscreenBackdrop|detailFullscreenDots/);
assert.match(html, /document\.documentElement\.classList\.add\("detail-image-fullscreen-open"\)/);
assert.match(html, /document\.body\.classList\.add\("detail-image-fullscreen-open"\)/);
assert.match(html, /event\.key==="Escape"/);

const gestureStart = html.indexOf("function detailFullscreenClampTransform(");
const gestureEnd = html.indexOf("function renderDetailFullscreenGallery(", gestureStart);
assert.ok(gestureStart > 0 && gestureEnd > gestureStart, "fullscreen gesture handlers are extractable for regression testing");
const gestureSource = html.slice(gestureStart, gestureEnd);

let clock = 1000;
const state = { closeCount: 0, selected: 0, animated: [] };
function classList(initial = []) {
  const values = new Set(initial);
  return {
    values,
    contains: value => values.has(value),
    add: (...names) => names.forEach(name => values.add(name)),
    remove: (...names) => names.forEach(name => values.delete(name)),
    toggle(name, force) {
      if (force === undefined) force = !values.has(name);
      if (force) values.add(name); else values.delete(name);
      return force;
    },
  };
}
function makeElement(initialClasses = []) {
  const listeners = new Map();
  return {
    dataset: {}, values: new Map(), listeners, classList: classList(initialClasses),
    style: {
      values: new Map(),
      setProperty(name, value) { this.values.set(name, value); },
      removeProperty(name) { this.values.delete(name); },
    },
    addEventListener(name, handler) { listeners.set(name, handler); },
    dispatch(name, event) { listeners.get(name)?.(event); },
    setAttribute(name, value) { this[name] = value; },
    setPointerCapture() {}, hasPointerCapture() { return true; }, releasePointerCapture() {},
  };
}
const slide = { clientWidth: 390, clientHeight: 844 };
const image = makeElement();
image.clientWidth = 300;
image.clientHeight = 400;
image.naturalWidth = 900;
image.naturalHeight = 1200;
image.closest = selector => selector === ".detail-fullscreen-slide" ? slide : null;
image.getBoundingClientRect = () => {
  const scale = Number(image.dataset.fullscreenZoomScale) || 1;
  const x = Number(image.values.get("--fullscreen-image-x")?.replace("px", "")) || 0;
  const y = Number(image.values.get("--fullscreen-image-y")?.replace("px", "")) || 0;
  return { left: 45 + x - (image.clientWidth * (scale - 1)) / 2, top: 80 + y - (image.clientHeight * (scale - 1)) / 2, width: image.clientWidth * scale, height: image.clientHeight * scale };
};
const track = makeElement();
track.clientWidth = 390;
track.clientHeight = 844;
track.scrollLeft = 0;
const viewer = makeElement(["show"]);
const closeButton = { focus() {} };
const root = { classList: classList() };
const body = { classList: classList() };
const document = {
  getElementById(id) {
    return ({ detailFullscreenTrack: track, detailImageFullscreen: viewer, detailFullscreenImage: image })[id] || null;
  },
};
const context = vm.createContext({
  document,
  window: { innerWidth: 390, innerHeight: 844 },
  currentGalleryImages: [{ src: "saved-1.jpg" }, { src: "saved-2.jpg" }, { src: "saved-3.jpg" }],
  currentGalleryIndex: 0,
  detailFullscreenPointers: new Map(),
  detailFullscreenGesture: null,
  detailFullscreenLastTap: null,
  detailFullscreenZoomState: { image: null, scale: 1, x: 0, y: 0 },
  detailFullscreenClearDrag() {
    viewer.classList.remove("is-dragging");
    viewer.style.removeProperty("--fullscreen-drag-y");
    viewer.style.removeProperty("--fullscreen-drag-opacity");
  },
  closeDetailImageFullscreen() { state.closeCount++; },
  setDetailPhoto(index) { context.currentGalleryIndex = index; state.selected = index; },
  animateDetailPhotoTrack(_track, index, duration) { state.animated.push({ index, duration }); },
  Date: class extends Date { static now() { return clock; } },
});
vm.runInContext(gestureSource + "\nthis.bindViewer=bindDetailFullscreenGestures;this.clampViewer=detailFullscreenClampTransform;this.applyViewer=detailFullscreenApplyTransform;this.resetViewer=resetDetailFullscreenZoom;this.zoomViewer=detailFullscreenToggleZoom;", context);
context.bindViewer();

function pointer(type, id, x, y) {
  const event = {
    pointerId: id, pointerType: "touch", button: 0, clientX: x, clientY: y,
    cancelable: true, defaultPrevented: false,
    target: { closest: selector => selector === ".detail-fullscreen-image" ? image : null },
    preventDefault() { this.defaultPrevented = true; },
  };
  track.dispatch(type, event);
  return event;
}

pointer("pointerdown", 1, 320, 400);
pointer("pointermove", 1, 310, 402);
pointer("pointerup", 1, 310, 402);
assert.ok(state.animated.some(entry => entry.index === 0), "an incomplete horizontal swipe snaps back smoothly");
pointer("pointerdown", 11, 320, 400);
pointer("pointermove", 11, 220, 402);
pointer("pointerup", 11, 220, 402);
assert.equal(state.selected, 1, "horizontal swipes advance to the next saved product image");

context.currentGalleryIndex = 0;
clock += 500;
pointer("pointerdown", 2, 180, 330);
pointer("pointerup", 2, 180, 330);
clock += 100;
pointer("pointerdown", 3, 181, 330);
pointer("pointerup", 3, 181, 330);
assert.equal(context.detailFullscreenZoomState.scale, 2.4, "double-tapping zooms into the image");

const verticalOffsetBeforePan = context.detailFullscreenZoomState.y;
pointer("pointerdown", 4, 180, 330);
pointer("pointermove", 4, 225, 370);
pointer("pointerup", 4, 225, 370);
assert.ok(context.detailFullscreenZoomState.x > 0, "a zoomed image can be panned horizontally");
assert.notEqual(context.detailFullscreenZoomState.y, verticalOffsetBeforePan, "a zoomed image can be panned vertically");

context.resetViewer();
clock += 400;
track.dispatch("dblclick", {
  clientX: 180, clientY: 330, cancelable: true,
  target: { closest: selector => selector === ".detail-fullscreen-image" ? image : null },
  preventDefault() {}, stopPropagation() {},
});
assert.equal(context.detailFullscreenZoomState.scale, 2.4, "desktop double-click zooms into the image");

context.resetViewer();
pointer("pointerdown", 5, 100, 300);
pointer("pointerdown", 6, 250, 300);
pointer("pointermove", 5, 25, 300);
assert.equal(context.detailFullscreenZoomState.scale, 1.5, "pinch gestures zoom the image continuously");
pointer("pointerup", 5, 25, 300);
pointer("pointerup", 6, 250, 300);

context.resetViewer();
pointer("pointerdown", 7, 180, 250);
pointer("pointermove", 7, 180, 430);
pointer("pointerup", 7, 180, 430);
assert.equal(state.closeCount, 1, "swiping down dismisses the viewer");

const bounded = context.applyViewer(image, 10, 10000, -10000);
assert.equal(bounded.scale, 4, "zoom is capped at four times the fitted image size");
assert.equal(bounded.x, 405, "horizontal panning is clamped to the image edges");
assert.equal(bounded.y, -378, "vertical panning is clamped to the image edges");
console.log("Product image viewer checks passed: black contained full-screen image, safe-area controls and counter, reduced motion, image navigation, double-tap zoom, pinch zoom, panning, swipe-down dismissal, and bounded movement.");
