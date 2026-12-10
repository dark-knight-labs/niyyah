import { frameMode, HOME, massRadius, placeLabel, project, spring, trailPoint, type Camera, type OrbitNode, type Point3 } from "./orbit-3d";

/** Radians per second of the gentle orbital drift (motion allowed, nothing inspected, nothing held). */
const DRIFT = 0.045;
/** A stable 0..1 phase per node, so momentum pulses do not march in step. */
const phase = (id: string) => { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return (h % 997) / 997; };

const axes = ["x", "y", "z", "yaw", "tilt", "zoom"] as const;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
type Hit = { node: OrbitNode; x: number; y: number; depth: number; r: number };
type XY = { x: number; y: number };

/** One controller per mounted plate. All invalidations share one pending animation frame. */
export function mountOrbit(canvas: HTMLCanvasElement, inspect: (id: string) => void) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas2D unavailable");
  const g = ctx;
  let nodes: OrbitNode[] = [],
    matches: Set<string> | null = null,
    selected: string | null = null;
  let hits: Hit[] = [],
    width = 0,
    height = 0,
    visible = false,
    raf = 0,
    last = 0;
  let yawVelocity = 0,
    tiltVelocity = 0;
  let pulse: { from: Point3; star: Point3; start: number } | null = null;
  let drifting = false;
  const pointers = new Map<number, XY>();
  const camera = { ...HOME },
    target = { ...HOME };
  const velocity: Camera = { x: 0, y: 0, z: 0, yaw: 0, tilt: 0, zoom: 0 };
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  let tokens = new Map<string, string>();
  const ink = (name: string) => tokens.get(name) || tokens.get("--foreground")!;
  const lettering = new Map<string, { text: string; width: number }>();
  function fitLabel(node: OrbitNode, limit: number) {
    const cached = lettering.get(node.id);
    if (cached) return cached;
    let text = node.label;
    if (g.measureText(text).width > limit) {
      const chars = Array.from(text);
      let low = 0,
        high = chars.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (g.measureText(chars.slice(0, mid).join("") + "…").width <= limit) low = mid;
        else high = mid - 1;
      }
      text = chars.slice(0, low).join("") + "…";
    }
    const result = { text, width: g.measureText(text).width };
    lettering.set(node.id, result);
    return result;
  }
  const at = (p: Point3) => project(p, camera, width, height);
  function circle(x: number, y: number, r: number, color: string, fill = false) {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    if (fill) {
      g.fillStyle = color;
      g.fill();
    } else {
      g.strokeStyle = color;
      g.stroke();
    }
  }
  function paint(now: number) {
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = ink("--paper");
    g.fillRect(0, 0, width, height);
    g.lineWidth = 1;
    for (const radius of [0.72, 0.88, 1.08]) {
      g.strokeStyle = ink(radius === 1.08 ? "--control-border" : "--border");
      g.setLineDash(radius === 1.08 ? [2, 5] : []);
      g.beginPath();
      let started = false;
      for (let i = 0; i <= 128; i++) {
        const a = (i * Math.PI) / 64,
          p = at({ x: radius * Math.cos(a), z: radius * Math.sin(a), y: 0 });
        if (!p) {
          started = false;
          continue;
        }
        if (started) g.lineTo(p.x, p.y);
        else g.moveTo(p.x, p.y);
        started = true;
      }
      g.stroke();
    }
    g.setLineDash([]);
    // Etched divisions stay on the orbital plane while the camera rotates.
    g.strokeStyle = ink("--control-border");
    g.globalAlpha = 0.68;
    g.beginPath();
    for (let i = 0; i < 72; i++) {
      const a = (i * Math.PI) / 36,
        extent = i % 6 === 0 ? 1.145 : 1.108;
      const p = at({ x: 1.08 * Math.cos(a), z: 1.08 * Math.sin(a), y: 0 });
      const q = at({ x: extent * Math.cos(a), z: extent * Math.sin(a), y: 0 });
      if (p && q) {
        g.moveTo(p.x, p.y);
        g.lineTo(q.x, q.y);
      }
    }
    g.stroke();
    g.globalAlpha = 1;
    hits = nodes
      .flatMap((node) => {
        const p = at(node);
        return p && (!matches || matches.has(node.id))
          ? [
              {
                ...p,
                node,
                r:
                  (node.kind === "sun" ? 12 : node.kind === "stream" || node.kind === "general" ? massRadius(7, node.mass) : 3.8) *
                  clamp(4 / p.depth, 0.8, 1.25),
              },
            ]
          : [];
      })
      .sort((a, b) => b.depth - a.depth);
    const byId = new Map(hits.map((h) => [h.node.id, h]));
    for (const h of hits) {
      const parent = h.node.parent && byId.get(h.node.parent);
      if (!parent) continue;
      // Curved orbital trails: a quadratic arc bowed sideways, tinted by the stream.
      const c = trailPoint(h, parent, 0.5, h.node.kind === "stream" ? 0.12 : 0.22);
      g.strokeStyle = h.node.stream && !h.node.cold ? ink("--stream-" + h.node.stream.color) : ink("--control-border");
      g.globalAlpha = h.node.kind === "stream" ? 0.22 : 0.38;
      g.beginPath();
      g.moveTo(h.x, h.y);
      g.quadraticCurveTo(c.cx, c.cy, parent.x, parent.y);
      g.stroke();
      // Momentum: while the plate drifts, a bead runs from live work and dominoes toward their stream, and from warm streams to the nucleus.
      if (drifting && (h.node.live || h.node.kind === "domino" || (h.node.kind === "stream" && !h.node.cold))) {
        const t = (now / (h.node.kind === "stream" ? 3600 : 2400) + phase(h.node.id)) % 1;
        const b = trailPoint(h, parent, t, h.node.kind === "stream" ? 0.12 : 0.22);
        g.globalAlpha = 0.85 * Math.sin(Math.PI * t);
        circle(b.x, b.y, h.node.kind === "stream" ? 2.2 : 1.8, ink("--accent"), true);
      }
    }
    const labels: { x: number; y: number; w: number }[] = [];
    for (const { node, x, y, r, depth } of hits) {
      g.globalAlpha = clamp(1.35 - depth * 0.1, 0.64, 1);
      const color = node.cold
        ? ink("--muted-foreground")
        : node.stream
          ? ink("--stream-" + node.stream.color)
          : ink("--accent");
      if (node.kind === "sun" || node.kind === "stream") {
        // Depth-scaled glow: nearer bodies shine a little more.
        g.save();
        g.shadowColor = color;
        g.shadowBlur = clamp(18 - depth * 2.5, 4, 14);
        circle(x, y, r + 4, ink("--paper"), true);
        g.restore();
        circle(x, y, r + 4 + (node.wins ? Math.min(8, node.wins) : 0), color);
      }
      if (node.live) {
        // A running Mac timer: a breathing ring (still when motion is reduced).
        const breath = drifting ? 0.5 + 0.5 * Math.sin(now / 320 + phase(node.id) * 6) : 0.5;
        g.save();
        g.globalAlpha = 0.35 + 0.45 * breath;
        g.lineWidth = 1.5;
        circle(x, y, r + 3 + 4 * breath, ink("--accent"));
        g.restore();
      }
      if (node.blockers?.length) {
        g.setLineDash([3, 3]);
        circle(x, y, r + 15, ink("--destructive"));
        g.setLineDash([]);
      }
      if (node.kind === "domino") {
        g.save();
        g.translate(x, y);
        g.rotate(Math.PI / 4);
        g.fillStyle = color;
        g.fillRect(-r, -r, r * 2, r * 2);
        g.restore();
      } else circle(x, y, r, color, true);
      if (node.kind === "sun") {
        circle(x, y, r * 0.55, ink("--accent-fg"));
        circle(x, y, r + 8, ink("--control-border"));
        g.beginPath();
        g.strokeStyle = ink("--accent");
        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4;
          g.moveTo(x + Math.cos(a) * (r + 10), y + Math.sin(a) * (r + 10));
          g.lineTo(x + Math.cos(a) * (r + 13), y + Math.sin(a) * (r + 13));
        }
        g.stroke();
      }
      if (selected === node.id) circle(x, y, r + 9, ink("--foreground"));
    }
    // Keep objective and stream lettering upright and clear of preceding labels.
    for (const h of [...hits].sort((a, b) => Number(b.node.kind === "sun") - Number(a.node.kind === "sun"))) {
      const { node, x, y, r } = h;
      if (node.kind !== "sun" && node.kind !== "stream" && node.kind !== "general" && selected !== node.id) continue;
      g.globalAlpha = 1;
      g.font = node.kind === "sun" ? "italic 15px Georgia, serif" : "12px system-ui";
      const { text: label, width: w } = fitLabel(node, Math.min(width * 0.35, 190));
      const spot = placeLabel(x, y, r + 4, w, labels, width);
      const lx = spot.x,
        ly = spot.y;
      labels.push({ x: lx, y: ly, w });
      g.strokeStyle = ink("--paper");
      g.lineWidth = 4;
      g.strokeText(label, lx, ly);
      g.fillStyle = ink("--foreground");
      g.fillText(label, lx, ly);
      g.lineWidth = 1;
    }
    g.globalAlpha = 1;
    if (pulse) {
      const t = (now - pulse.start) / 650;
      if (t >= 1 || reduce.matches) pulse = null;
      else {
        const from = t < 0.5 ? pulse.from : pulse.star,
          to = t < 0.5 ? pulse.star : HOME;
        const u = t < 0.5 ? 2 * t : 2 * t - 1;
        const p = at({
          x: from.x + (to.x - from.x) * u,
          y: from.y + (to.y - from.y) * u - 0.12 * Math.sin(Math.PI * u),
          z: from.z + (to.z - from.z) * u,
        });
        if (p) circle(p.x, p.y, 3, ink("--accent"), true);
      }
    }
    canvas.dataset.frames = String(Number(canvas.dataset.frames || 0) + 1);
  }

  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    last = 0;
    canvas.dataset.animating = "false";
  }
  function draw(now: number) {
    raf = 0;
    if (frameMode(visible && !document.hidden, width, height, reduce.matches, true) === "pause") {
      stop();
      return;
    }
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 1 / 60);
    last = now;
    if (reduce.matches) {
      yawVelocity = tiltVelocity = 0;
      pulse = null;
    }
    target.yaw += yawVelocity * dt;
    target.tilt = clamp(target.tilt + tiltVelocity * dt, 0.16, 1.23);
    yawVelocity *= Math.exp(-7 * dt);
    tiltVelocity *= Math.exp(-7 * dt);
    let moving = Math.abs(yawVelocity) + Math.abs(tiltVelocity) > 0.002;
    // Gentle orbital drift: only with motion allowed, nothing inspected and no pointer held.
    drifting = !reduce.matches && !selected && pointers.size === 0 && nodes.length > 1;
    if (drifting) {
      target.yaw += DRIFT * dt;
      moving = true;
    }
    for (const key of axes) {
      const step = spring(camera[key], velocity[key], target[key], dt);
      if (reduce.matches || (Math.abs(step.value - target[key]) < 0.00015 && Math.abs(step.velocity) < 0.001)) {
        camera[key] = target[key];
        velocity[key] = 0;
      } else {
        camera[key] = step.value;
        velocity[key] = step.velocity;
        moving = true;
      }
    }
    paint(now);
    if (frameMode(true, width, height, reduce.matches, moving || !!pulse) === "animate") {
      canvas.dataset.animating = "true";
      raf = requestAnimationFrame(draw);
    } else stop();
  }
  function invalidate() {
    stop();
    if (visible && !document.hidden && width && height) draw(performance.now());
  }
  /** Pointer input arrives faster than the display: with motion on, coalesce it into the next frame. */
  function schedule() {
    if (reduce.matches || !visible || document.hidden) invalidate();
    else if (!raf) raf = requestAnimationFrame(draw);
  }
  function palette() {
    const style = getComputedStyle(document.documentElement);
    const keys = [
      "--paper",
      "--foreground",
      "--border",
      "--muted-foreground",
      "--control-border",
      "--accent",
      "--accent-fg",
      "--destructive",
      ...nodes.flatMap((n) => (n.stream ? ["--stream-" + n.stream.color] : [])),
    ];
    tokens = new Map(keys.map((k) => [k, style.getPropertyValue(k).trim()]));
    if (!tokens.get("--paper")) tokens.set("--paper", style.getPropertyValue("--background").trim());
    invalidate();
  }
  const resize = new ResizeObserver(([entry]) => {
    lettering.clear();
    width = entry.contentRect.width;
    height = entry.contentRect.height;
    invalidate();
  });
  const intersection = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    invalidate();
  });
  const observer = new MutationObserver(palette);
  resize.observe(canvas);
  intersection.observe(canvas);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-skin", "data-theme", "style"],
  });
  let origin: XY | null = null,
    dragged = false,
    sample = 0;
  const distance = () => {
    const [a, b] = [...pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const zoom = (factor: number) => {
    target.zoom = clamp(target.zoom * factor, 0.6, 2.7);
    invalidate();
  };
  const abort = new AbortController(),
    opt = { signal: abort.signal };
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0) return;
      canvas.focus({ preventScroll: true });
      // Touch already targets the canvas implicitly; capturing it would let lostpointercapture end a pinch early.
      if (e.pointerType !== "touch")
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          /* The pointer may already be gone (synthetic or released mid-event); the drag still tracks it. */
        }
      const pt = { x: e.clientX, y: e.clientY };
      pointers.set(e.pointerId, pt);
      if (pointers.size === 1) {
        origin = pt;
        dragged = false;
      } else dragged = true;
      yawVelocity = tiltVelocity = 0;
      sample = e.timeStamp;
    },
    opt,
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
        release(e, true); // the button came up outside the window: no pointerup ever arrives
        return;
      }
      if (pointers.size >= 2) {
        const before = distance();
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const after = distance();
        // Touching fingers have no usable ratio; never fall through to an orbit drag mid-pinch.
        if (before > 1 && after > 1) {
          target.zoom = clamp(target.zoom * (after / before), 0.6, 2.7);
          schedule();
        }
        return;
      }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!origin || (!dragged && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < 4)) return;
      dragged = true;
      const dx = (e.clientX - prev.x) * 0.009,
        dy = (e.clientY - prev.y) * 0.007;
      target.yaw += dx;
      target.tilt = clamp(target.tilt + dy, 0.16, 1.23);
      const dt = Math.max(0.016, (e.timeStamp - sample) / 1000);
      sample = e.timeStamp;
      // Store the release velocity on the pointer; inertia starts only after release.
      releaseYaw = clamp(dx / dt, -4, 4);
      releaseTilt = clamp(dy / dt, -2, 2);
      schedule();
    },
    opt,
  );
  let releaseYaw = 0,
    releaseTilt = 0;
  function release(e: PointerEvent, canceled: boolean) {
    if (!pointers.delete(e.pointerId)) return; // lost capture after a normal up
    if (pointers.size) {
      dragged = true;
      origin = [...pointers.values()][0];
      releaseYaw = releaseTilt = 0;
      return;
    }
    if (!canceled && !dragged) {
      const box = canvas.getBoundingClientRect(),
        x = e.clientX - box.left,
        y = e.clientY - box.top;
      const hit = [...hits].reverse().find((h) => Math.hypot(x - h.x, y - h.y) <= Math.max(h.r + 4, 11));
      if (hit) inspect(hit.node.id);
    } else if (!canceled && e.timeStamp - sample < 90) {
      yawVelocity = releaseYaw;
      tiltVelocity = releaseTilt;
    }
    origin = null;
    releaseYaw = releaseTilt = 0;
    invalidate();
  }
  canvas.addEventListener("pointerup", (e) => release(e, false), opt);
  canvas.addEventListener("pointercancel", (e) => release(e, true), opt);
  canvas.addEventListener(
    "lostpointercapture",
    (e) => {
      // Only pointerup/pointercancel end a pinch; a capture lost mid-gesture must not drop one finger.
      if (e.pointerType !== "touch" && pointers.size <= 1) release(e, true);
    },
    opt,
  );
  canvas.addEventListener(
    "wheel",
    (e) => {
      if (e.deltaY === 0) return; // a horizontal trackpad swipe belongs to the page
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * (height || 400) : e.deltaY;
      zoom(Math.exp(-clamp(dy, -180, 180) * 0.002));
    },
    { ...opt, passive: false },
  );
  document.addEventListener("visibilitychange", invalidate, opt);
  reduce.addEventListener("change", invalidate, opt);
  scheme.addEventListener("change", palette, opt);
  window.addEventListener("resize", invalidate, opt);
  return {
    scene(next: OrbitNode[]) {
      lettering.clear();
      nodes = next;
      palette();
    },
    highlight(ids: Set<string> | null) {
      matches = ids;
      invalidate();
    },
    focus(id: string | null) {
      selected = id;
      const n = nodes.find((n) => n.id === id);
      yawVelocity = tiltVelocity = 0;
      if (n) Object.assign(target, { x: n.x * 0.32, y: n.y * 0.32, z: n.z * 0.32, zoom: n.kind === "sun" ? 1 : 1.12 });
      else Object.assign(target, HOME);
      invalidate();
    },
    pulse(id: string) {
      const from = nodes.find((n) => n.id === id),
        star = nodes.find((n) => n.id === from?.parent);
      if (from && star && !reduce.matches) {
        pulse = { from, star, start: performance.now() };
        invalidate();
      }
    },
    zoom,
    /** The camera target and live pointers, for tests and diagnostics. */
    view() {
      return { zoom: target.zoom, yaw: target.yaw, tilt: target.tilt, pointers: pointers.size };
    },
    destroy() {
      stop();
      abort.abort();
      resize.disconnect();
      intersection.disconnect();
      observer.disconnect();
    },
  };
}
