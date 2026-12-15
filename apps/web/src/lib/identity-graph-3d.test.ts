import { describe, expect, it } from "vitest";
import type { CompassData, RoleData } from "./compass-api";
import {
  DEFAULT_CAMERA,
  PARTICLE_BOUNDS,
  PARTICLE_COUNT_DESKTOP,
  PARTICLE_COUNT_MOBILE,
  createParticleField,
  projectXYZInto,
  stepParticleField,
  EMPTY_SUPPORT_PREFS,
  NORTH_STAR_ID,
  applySupportOverrides,
  buildIdentityGraph,
  classifyIdentityArchetype,
  computeArcControlPoint,
  deriveIdentityActivity,
  edgeKey,
  hasCustomSupportPrefs,
  hitTestNode,
  inferSupportLinks,
  orbitPlaneNormal,
  orbitPositionAt,
  placeLabelRect,
  projectPoint3D,
  roleNodeId,
  sampleBezier3D,
  sampleOrbitTrack3D,
  sortByDepthDesc,
  type SupportGraphPrefs,
} from "./identity-graph-3d";
import type { StreamMeta } from "./streams";
import type { PipelineStreamData, QuarterStreamData } from "./vault-types";

const makeRole = (id: number, name: string, one_thing: string, extra: Partial<RoleData> = {}): RoleData => ({
  id,
  name,
  color: "emerald",
  stream: null,
  domain: name,
  eventually: "",
  one_thing,
  arabic_name: "",
  ...extra,
});

const sampleStreams: Pick<StreamMeta, "id" | "label" | "color">[] = [
  { id: "studio", label: "Studio", color: "var(--stream-violet)" },
  { id: "shop", label: "Shop", color: "var(--stream-amber)" },
];

const sampleQuarter: { objective: string; objective_ar: string; streams: Pick<QuarterStreamData, "stream" | "status" | "goal_checklist">[] } = {
  objective: "Allah SWT's satisfaction",
  objective_ar: "رضا الله",
  streams: [
    {
      stream: "studio",
      status: "committed",
      goal_checklist: [
        { id: "g1", text: "Ship 3D graph", done: true },
        { id: "g2", text: "Launch mobile", done: false },
      ],
    },
  ],
};

const samplePipelines: { streams: Pick<PipelineStreamData, "stream" | "items">[] } = {
  streams: [
    {
      stream: "studio",
      items: [
        {
          line: 1, hash: "a", text: "Wire 3D canvas", description: "", blocked_by: [], lane: "now",
          checkpoint: null, added: null, done_on: null, focus: null, products: [], done: false,
          age_days: 1, stale: false, goal_ref: null,
        },
        {
          line: 2, hash: "b", text: "Ship polish", description: "", blocked_by: [], lane: "next",
          checkpoint: null, added: null, done_on: null, focus: null, products: [], done: false,
          age_days: 1, stale: false, goal_ref: null,
        },
      ],
    },
  ],
};

describe("B-184 3D Perspective Engine & Support Flow Graph", () => {
  it("projects North Star apex above the identity ring and scales foreground nodes larger than background nodes", () => {
    const north = projectPoint3D({ x: 0, y: -0.76, z: 0 }, DEFAULT_CAMERA, 1200, 460);
    const front = projectPoint3D({ x: 0, y: 0.36, z: 1.0 }, DEFAULT_CAMERA, 1200, 460);
    const back = projectPoint3D({ x: 0, y: 0.36, z: -1.0 }, DEFAULT_CAMERA, 1200, 460);

    expect(north.visible).toBe(true);
    expect(front.visible).toBe(true);
    expect(back.visible).toBe(true);
    expect(north.y).toBeLessThan(back.y);
    expect(back.y).toBeLessThan(front.y);
    expect(front.depth).toBeLessThan(back.depth);
    expect(front.scale).toBeGreaterThan(back.scale);

    // Orbiting camera yaw moves off-axis points horizontally
    const rotated = projectPoint3D({ x: 1.5, y: 0.36, z: 0.4 }, { ...DEFAULT_CAMERA, yaw: DEFAULT_CAMERA.yaw + 0.8 }, 1200, 460);
    const initial = projectPoint3D({ x: 1.5, y: 0.36, z: 0.4 }, DEFAULT_CAMERA, 1200, 460);
    expect(Math.abs(rotated.x - initial.x)).toBeGreaterThan(30);
  });

  it("sorts back-to-front by painter's algorithm and hit-tests nearest sphere first", () => {
    const sorted = sortByDepthDesc([
      { id: "near", depth: 4.1 },
      { id: "far", depth: 6.8 },
      { id: "mid", depth: 5.4 },
    ]);
    expect(sorted.map((s) => s.id)).toEqual(["far", "mid", "near"]);

    const hit = hitTestNode(
      [
        { id: "back", x: 200, y: 200, radius: 40, depth: 6.5 },
        { id: "front", x: 210, y: 200, radius: 44, depth: 4.3 },
      ],
      205,
      200,
    );
    expect(hit?.id).toBe("front");
    expect(hitTestNode([{ id: "a", x: 100, y: 100, radius: 30, depth: 5 }], 400, 400)).toBeNull();
  });

  it("samples smooth 3D Bezier support curves and places non-overlapping label pills", () => {
    const a = { x: -1.4, y: 0.36, z: 0.6 };
    const b = { x: 1.4, y: 0.36, z: 0.6 };
    const ctrlPos = computeArcControlPoint(a, b, "peer", 1);
    const ctrlNeg = computeArcControlPoint(b, a, "peer", -1);
    expect(ctrlPos.z).not.toBeCloseTo(ctrlNeg.z, 2);

    const pts = sampleBezier3D(a, ctrlPos, b, 16);
    expect(pts).toHaveLength(17);
    expect(pts[0]).toEqual(a);
    expect(pts[16]).toEqual(b);

    const placed = [{ x: 100, y: 100, w: 120, h: 32 }];
    const picked = placeLabelRect(
      [
        { x: 105, y: 105, w: 120, h: 32 },
        { x: 260, y: 105, w: 120, h: 32 },
      ],
      placed,
      800,
      460,
    );
    expect(picked.x).toBe(260);
  });

  it("infers Mission & Vision-grounded semantic support flows across domain archetypes", () => {
    const roles = [
      makeRole(1, "Soul", "Hajj with my Mother", { color: "emerald" }),
      makeRole(2, "Athlete", "Injury-free marathon strength", { color: "cyan" }),
      makeRole(3, "Builder", "Ship enduring AI-native studio", { stream: "studio", color: "violet" }),
      makeRole(4, "Guardian", "Entrepreneurial mindset at home", { color: "amber" }),
    ];
    expect(classifyIdentityArchetype(roles[0])).toBe("soul");
    expect(classifyIdentityArchetype(roles[1])).toBe("body");
    expect(classifyIdentityArchetype(roles[2])).toBe("builder");
    expect(classifyIdentityArchetype(roles[3])).toBe("family");

    const edges = inferSupportLinks(
      roles,
      "Allah SWT's satisfaction. Pray with sincerity, build with excellence, recover with wisdom.",
      "A family guided and close, healthy body, enduring studio with zero debt.",
    );

    const peerEdges = edges.filter((e) => e.kind === "peer");
    const apexEdges = edges.filter((e) => e.kind === "north-star");

    expect(apexEdges).toHaveLength(4);
    expect(apexEdges.find((e) => e.fromId === roleNodeId(1))?.reason).toContain("sincerity");
    expect(apexEdges.find((e) => e.fromId === roleNodeId(4))?.reason).toContain("generational");

    // Every identity feeds at least one peer and is supported by at least one peer
    for (const role of roles) {
      const nid = roleNodeId(role.id);
      expect(peerEdges.some((e) => e.fromId === nid)).toBe(true);
      expect(peerEdges.some((e) => e.toId === nid)).toBe(true);
    }
    expect(peerEdges.some((e) => e.fromId === roleNodeId(2) && e.toId === roleNodeId(3))).toBe(true);
    expect(peerEdges.some((e) => e.fromId === roleNodeId(3) && e.toId === roleNodeId(4))).toBe(true);
  });

  it("guarantees a connected support flywheel even for arbitrary custom identities", () => {
    const customRoles = [
      makeRole(10, "Navigator", "Chart unexplored waters"),
      makeRole(11, "Artisan", "Carve walnut heirlooms"),
      makeRole(12, "Archivist", "Preserve oral histories"),
    ];
    const edges = inferSupportLinks(customRoles, "", "");
    const peers = edges.filter((e) => e.kind === "peer");
    const apex = edges.filter((e) => e.kind === "north-star");

    expect(apex).toHaveLength(3);
    for (const r of customRoles) {
      const nid = roleNodeId(r.id);
      expect(peers.some((e) => e.fromId === nid)).toBe(true);
      expect(peers.some((e) => e.toId === nid)).toBe(true);
    }
  });

  it("applies custom support-link additions, edits, removals, and guards against stale/self links", () => {
    const roles = [
      makeRole(1, "Soul", "Sincere prayer"),
      makeRole(2, "Builder", "Ship product"),
      makeRole(3, "Artisan", "Craft heirloom"),
    ];
    const inferred = inferSupportLinks(roles, "Sincere craft", "");
    const validIds = new Set([NORTH_STAR_ID, roleNodeId(1), roleNodeId(2), roleNodeId(3)]);
    const firstPeer = inferred.find((e) => e.kind === "peer")!;
    const firstApex = inferred.find((e) => e.kind === "north-star" && e.fromId === roleNodeId(1))!;
    // Pick a valid pair not already present in inferred peer links
    const customTarget = [roleNodeId(1), roleNodeId(2), roleNodeId(3)].find(
      (tid) => tid !== roleNodeId(3) && !inferred.some((e) => e.fromId === roleNodeId(3) && e.toId === tid),
    ) ?? roleNodeId(2);

    const prefs: SupportGraphPrefs = {
      added: [
        { id: "c1", fromId: roleNodeId(3), toId: customTarget, reason: "funds charity & calm" },
        { id: "c-self", fromId: roleNodeId(1), toId: roleNodeId(1), reason: "invalid self loop" },
        { id: "c-stale", fromId: roleNodeId(1), toId: roleNodeId(999), reason: "deleted role" },
      ],
      edited: { [edgeKey(firstPeer.fromId, firstPeer.toId)]: "anchors daily barakah" },
      removed: [edgeKey(firstApex.fromId, firstApex.toId)],
    };

    expect(hasCustomSupportPrefs(EMPTY_SUPPORT_PREFS)).toBe(false);
    expect(hasCustomSupportPrefs(prefs)).toBe(true);

    const merged = applySupportOverrides(inferred, prefs, validIds);
    expect(merged.find((e) => e.fromId === firstPeer.fromId && e.toId === firstPeer.toId)?.reason).toBe("anchors daily barakah");
    expect(merged.some((e) => e.fromId === firstApex.fromId && e.toId === firstApex.toId)).toBe(false);
    expect(merged.some((e) => e.id === "c1" && e.source === "custom" && e.reason === "funds charity & calm")).toBe(true);
    expect(merged.some((e) => e.id === "c-self" || e.id === "c-stale")).toBe(false);
  });

  it("builds complete 3D graph with large node radii, CSS variable tokens only, and live stream telemetry", () => {
    const roles = [
      makeRole(1, "Soul", "Hajj with Mother", { color: "emerald" }),
      makeRole(2, "Builder", "Ship Niyyah", { stream: "studio", color: "teal" }),
      makeRole(3, "Merchant", "Launch store", { stream: "shop", color: "amber" }),
      makeRole(4, "Guardian", "Calm home", { color: "violet" }),
    ];
    const compass: CompassData = {
      mission: "Allah SWT's satisfaction.",
      vision: "Enduring studio and guided family.",
      vision_horizon: "2040",
      updated_at: null,
    };
    const { nodes, edges } = buildIdentityGraph({
      roles,
      quarter: sampleQuarter,
      compass,
      streams: sampleStreams,
      pipelines: samplePipelines,
    });

    expect(nodes).toHaveLength(5);
    const north = nodes.find((n) => n.id === NORTH_STAR_ID)!;
    expect(north.baseRadius).toBeGreaterThanOrEqual(44);
    expect(north.colorVar).toBe("var(--accent)");

    for (const node of nodes.filter((n) => n.kind === "identity")) {
      expect(node.baseRadius).toBeGreaterThanOrEqual(34);
      expect(node.colorVar).toMatch(/^var\(--/);
    }

    const builderNode = nodes.find((n) => n.id === roleNodeId(2))!;
    expect(builderNode.telemetry).toEqual({
      goalsDone: 1,
      goalsTotal: 2,
      goalsPct: 50,
      nowCount: 1,
      nextCount: 1,
      openCount: 2,
    });
    expect(edges.length).toBeGreaterThanOrEqual(8);
  });

  it("B-186: assigns distinct inclined Keplerian elliptical orbits that counter-orbit around central North Star", () => {
    const roles = [
      makeRole(1, "Soul", "Hajj with Mother", { color: "emerald" }),
      makeRole(2, "Athlete", "Injury-free strength", { color: "cyan" }),
      makeRole(3, "Builder", "Ship Niyyah", { stream: "studio", color: "teal" }),
      makeRole(4, "Guardian", "Calm home", { color: "violet" }),
    ];
    const { nodes } = buildIdentityGraph({
      roles,
      quarter: sampleQuarter,
      compass: null,
      streams: sampleStreams,
      pipelines: samplePipelines,
    });

    const north = nodes.find((n) => n.id === NORTH_STAR_ID)!;
    expect(north.pos).toEqual({ x: 0, y: 0, z: 0 });
    expect(north.orbit).toBeUndefined();

    const planets = nodes.filter((n) => n.kind === "identity");
    expect(planets).toHaveLength(4);

    // Adjacent identities counter-orbit (+1, -1, +1, -1) with staggered semi-major axes and Keplerian speed ordering.
    expect(planets.map((p) => p.orbit?.direction)).toEqual([1, -1, 1, -1]);
    for (let i = 0; i < planets.length; i++) {
      const orbit = planets[i].orbit!;
      expect(orbit.eccentricity).toBeGreaterThanOrEqual(0.12);
      expect(orbit.eccentricity).toBeLessThanOrEqual(0.22);
      expect(orbit.semiMinor).toBeCloseTo(orbit.semiMajor * Math.sqrt(1 - orbit.eccentricity ** 2), 6);

      if (i > 0) {
        const prevOrbit = planets[i - 1].orbit!;
        expect(orbit.semiMajor).toBeGreaterThan(prevOrbit.semiMajor);
        expect(orbit.angularSpeed).toBeLessThan(prevOrbit.angularSpeed);
      }

      // Every sampled point at different times t lies strictly on the orbit's 3D inclined plane (n · p == 0).
      const normal = orbitPlaneNormal(orbit);
      const p0 = orbitPositionAt(orbit, 0);
      const p1 = orbitPositionAt(orbit, 3.5);
      const p2 = orbitPositionAt(orbit, 9.0);
      expect(p0).toEqual(planets[i].pos);

      for (const p of [p0, p1, p2]) {
        const dot = normal.x * p.x + normal.y * p.y + normal.z * p.z;
        expect(dot).toBeCloseTo(0, 6);
      }
      // Body actually moves in 3D space over time t and completes a closed orbit after one full period.
      expect(Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z)).toBeGreaterThan(0.2);
      const fullPeriod = (Math.PI * 2) / orbit.angularSpeed;
      const pFull = orbitPositionAt(orbit, fullPeriod);
      expect(pFull.x).toBeCloseTo(p0.x, 5);
      expect(pFull.y).toBeCloseTo(p0.y, 5);
      expect(pFull.z).toBeCloseTo(p0.z, 5);

      // Orbit track is a closed 3D ellipse lying on the same tilted plane.
      const track = sampleOrbitTrack3D(orbit, 48);
      expect(track).toHaveLength(49);
      expect(track[0].x).toBeCloseTo(track[48].x, 5);
      expect(track[0].y).toBeCloseTo(track[48].y, 5);
      expect(track[0].z).toBeCloseTo(track[48].z, 5);
    }

    // Verify orbital planes are genuinely distinct in 3D (pairwise plane normals not colinear)
    // and adjacent bodies sweep in opposite rotational sense around their respective normals.
    for (let i = 1; i < planets.length; i++) {
      const nA = orbitPlaneNormal(planets[i - 1].orbit!);
      const nB = orbitPlaneNormal(planets[i].orbit!);
      const cosBetween = Math.abs(nA.x * nB.x + nA.y * nB.y + nA.z * nB.z);
      expect(cosBetween).toBeLessThan(0.99);

      const senseOf = (orbit: NonNullable<typeof planets[number]["orbit"]>) => {
        const n = orbitPlaneNormal(orbit);
        const a = orbitPositionAt(orbit, 0);
        const b = orbitPositionAt(orbit, 0.25);
        // Cross product (a × b) dotted with orbital plane normal gives signed sweep sense.
        const cx = a.y * b.z - a.z * b.y;
        const cy = a.z * b.x - a.x * b.z;
        const cz = a.x * b.y - a.y * b.x;
        return cx * n.x + cy * n.y + cz * n.z;
      };
      expect(Math.sign(senseOf(planets[i - 1].orbit!))).toBe(-Math.sign(senseOf(planets[i].orbit!)));
    }
  });

  it("B-186: centers Allah SWT's satisfaction as North Star and distinguishes Active vs Quiet orbits from live telemetry", () => {
    const roles = [
      makeRole(1, "Soul", "Hajj with Mother", { color: "emerald" }),
      makeRole(2, "Builder", "Ship Niyyah", { stream: "studio", color: "teal" }),
      makeRole(3, "Guardian", "Calm home", { stream: "shop", color: "violet" }),
    ];
    // Empty quarter objective gracefully falls back to "Allah SWT's satisfaction"
    const fallbackGraph = buildIdentityGraph({
      roles,
      quarter: { objective: "   ", objective_ar: "رضا الله", streams: sampleQuarter.streams },
      compass: null,
      streams: sampleStreams,
      pipelines: samplePipelines,
    });
    const north = fallbackGraph.nodes.find((n) => n.id === NORTH_STAR_ID)!;
    expect(north.objective).toBe("Allah SWT's satisfaction");
    expect(north.objectiveAr).toBe("رضا الله");

    // Linked studio stream has 1 Now + 1 Next + 1/2 Goals -> Active
    const builder = fallbackGraph.nodes.find((n) => n.id === roleNodeId(2))!;
    expect(builder.activityStatus).toBe("active");
    expect(builder.activitySummary).toBe("Active · 1 Now · 1 Next");

    // Unlinked role (Soul) and linked stream with 0 active work (Guardian/shop) -> Quiet
    const soul = fallbackGraph.nodes.find((n) => n.id === roleNodeId(1))!;
    const guardian = fallbackGraph.nodes.find((n) => n.id === roleNodeId(3))!;
    expect(soul.activityStatus).toBe("quiet");
    expect(soul.activitySummary).toBe("Quiet · no active work yet");
    expect(guardian.activityStatus).toBe("quiet");
    expect(guardian.activitySummary).toBe("Quiet · no active work yet");

    // Direct helper check for goalsDone-only active case
    expect(
      deriveIdentityActivity({ goalsDone: 1, goalsTotal: 3, goalsPct: 33, nowCount: 0, nextCount: 0, openCount: 0 }),
    ).toEqual({ status: "active", summary: "Active · 1/3 Goals" });
  });
});

describe("B-187 ambient monochrome particle field", () => {
  it("is deterministic, sized per viewport, and starts inside bounds", () => {
    const a = createParticleField(PARTICLE_COUNT_DESKTOP);
    const b = createParticleField(PARTICLE_COUNT_DESKTOP);
    expect(a.positions).toEqual(b.positions);
    expect(a.positions.length).toBe(140 * 3);
    expect(createParticleField(PARTICLE_COUNT_MOBILE).count).toBe(70);
    for (let i = 0; i < a.positions.length; i++) {
      const bound = [PARTICLE_BOUNDS.x, PARTICLE_BOUNDS.y, PARTICLE_BOUNDS.z][i % 3];
      expect(Math.abs(a.positions[i])).toBeLessThanOrEqual(bound);
      expect(Math.abs(a.velocities[i])).toBeLessThanOrEqual(0.003);
    }
  });

  it("drifts in place and bounces off bounds without escaping or reallocating", () => {
    const f = createParticleField(10, 7);
    const positionsRef = f.positions;
    f.positions[0] = PARTICLE_BOUNDS.x - 0.001;
    f.velocities[0] = 0.003;
    stepParticleField(f, 1);
    expect(f.positions[0]).toBe(Math.fround(PARTICLE_BOUNDS.x));
    expect(f.velocities[0]).toBeLessThan(0);
    for (let s = 0; s < 5000; s++) stepParticleField(f, 1.5);
    expect(f.positions).toBe(positionsRef);
    for (let i = 0; i < f.positions.length; i++) {
      const bound = [PARTICLE_BOUNDS.x, PARTICLE_BOUNDS.y, PARTICLE_BOUNDS.z][i % 3];
      expect(Math.abs(f.positions[i])).toBeLessThanOrEqual(bound + 1e-6);
    }
  });

  it("projectXYZInto matches projectPoint3D exactly", () => {
    const out = new Float32Array(4);
    const cam = { ...DEFAULT_CAMERA, yaw: 0.7, pitch: 0.3, zoom: 1.2 };
    for (const [w, h] of [[1280, 470], [390, 390]] as const) {
      for (const p of [{ x: 1.2, y: -0.4, z: 0.8 }, { x: -3.1, y: 2, z: -2.5 }]) {
        const ref = projectPoint3D(p, cam, w, h);
        expect(projectXYZInto(out, 0, p.x, p.y, p.z, cam, w, h)).toBe(ref.visible);
        expect(out[0]).toBeCloseTo(ref.x, 2);
        expect(out[1]).toBeCloseTo(ref.y, 2);
        expect(out[2]).toBeCloseTo(ref.depth, 4);
        expect(out[3]).toBeCloseTo(ref.scale, 4);
      }
    }
    expect(projectXYZInto(out, 0, 0, 0, 9, DEFAULT_CAMERA, 800, 400)).toBe(false);
  });
});
