import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountOrbit } from "./orbit-canvas";

// A minimal DOM for the controller: events on an EventTarget canvas, a no-op 2D context, inert observers.
class FakeCanvas extends EventTarget {
  width = 0;
  height = 0;
  dataset: Record<string, string> = {};
  setPointerCapture = vi.fn();
  focus() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 400, height: 300 };
  }
  getContext() {
    const ctx: object = new Proxy(
      {},
      { get: (_, key) => (key === "measureText" ? () => ({ width: 0 }) : () => ctx), set: () => true },
    );
    return ctx;
  }
}
class Inert {
  observe() {}
  disconnect() {}
}
const listeners = { addEventListener() {}, removeEventListener() {} };

function event(type: string, props: Record<string, number | string>) {
  const e = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries(props)) Object.defineProperty(e, key, { value });
  return e;
}
const down = (id: number, x: number, y: number, pointerType = "touch") =>
  event("pointerdown", { pointerId: id, clientX: x, clientY: y, button: 0, buttons: 1, pointerType, timeStamp: 1 });
const move = (id: number, x: number, y: number, pointerType = "touch", buttons = 1) =>
  event("pointermove", { pointerId: id, clientX: x, clientY: y, buttons, pointerType, timeStamp: 20 });

let canvas: FakeCanvas, orbit: ReturnType<typeof mountOrbit>;
beforeEach(() => {
  vi.stubGlobal("window", { devicePixelRatio: 1, ...listeners });
  vi.stubGlobal("document", { hidden: false, documentElement: {}, ...listeners });
  vi.stubGlobal("matchMedia", () => ({ matches: false, ...listeners }));
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  vi.stubGlobal("ResizeObserver", Inert);
  vi.stubGlobal("IntersectionObserver", Inert);
  vi.stubGlobal("MutationObserver", Inert);
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  canvas = new FakeCanvas();
  orbit = mountOrbit(canvas as unknown as HTMLCanvasElement, () => {});
});
afterEach(() => {
  orbit.destroy();
  vi.unstubAllGlobals();
});

describe("orbit pointer input", () => {
  it("keeps a two-finger pinch through lostpointercapture and ignores a zero-distance frame", () => {
    canvas.dispatchEvent(down(1, 0, 0));
    canvas.dispatchEvent(down(2, 100, 0));
    expect(canvas.setPointerCapture).not.toHaveBeenCalled();
    canvas.dispatchEvent(event("lostpointercapture", { pointerId: 1, pointerType: "touch" }));
    expect(orbit.view().pointers).toBe(2);
    canvas.dispatchEvent(move(2, 200, 0));
    expect(orbit.view().zoom).toBeCloseTo(2);
    const { yaw, tilt } = orbit.view();
    canvas.dispatchEvent(move(2, 0, 0)); // fingers touch: no ratio, no snap to the 0.6 floor, no orbit drag
    expect(orbit.view()).toMatchObject({ zoom: expect.closeTo(2), yaw, tilt, pointers: 2 });
    canvas.dispatchEvent(move(2, 50, 0)); // and the pinch resumes from a usable distance
    expect(orbit.view().zoom).toBeCloseTo(2);
  });
  it("survives a pointer that cannot be captured", () => {
    canvas.setPointerCapture.mockImplementation(() => {
      throw new DOMException("gone", "NotFoundError");
    });
    expect(() => canvas.dispatchEvent(down(7, 10, 10, "mouse"))).not.toThrow();
    expect(orbit.view().pointers).toBe(1);
  });
  it("ends a mouse drag whose button was released outside the canvas", () => {
    canvas.dispatchEvent(down(1, 0, 0, "mouse"));
    canvas.dispatchEvent(move(1, 60, 0, "mouse"));
    const yaw = orbit.view().yaw;
    expect(yaw).not.toBe(-0.18);
    canvas.dispatchEvent(move(1, 120, 0, "mouse", 0));
    expect(orbit.view()).toMatchObject({ pointers: 0, yaw });
    canvas.dispatchEvent(move(1, 200, 0, "mouse"));
    expect(orbit.view().yaw).toBe(yaw);
  });
});

describe("orbit wheel", () => {
  it("leaves a horizontal swipe to the page", () => {
    const swipe = event("wheel", { deltaX: 40, deltaY: 0, deltaMode: 0 });
    canvas.dispatchEvent(swipe);
    expect(swipe.defaultPrevented).toBe(false);
    expect(orbit.view().zoom).toBe(1);
  });
  it("scales line-mode wheels to pixels", () => {
    const lines = event("wheel", { deltaY: -3, deltaMode: 1 });
    canvas.dispatchEvent(lines);
    expect(lines.defaultPrevented).toBe(true);
    expect(orbit.view().zoom).toBeCloseTo(Math.exp(48 * 0.002));
    canvas.dispatchEvent(event("wheel", { deltaY: 1, deltaMode: 2 }));
    expect(orbit.view().zoom).toBeCloseTo(Math.exp(48 * 0.002) * Math.exp(-180 * 0.002));
  });
});
