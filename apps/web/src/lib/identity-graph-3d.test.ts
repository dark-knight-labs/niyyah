import { describe, expect, it } from "vitest";
import type { CompassData, RoleData } from "./compass-api";
import {
  DEFAULT_CAMERA,
  EMPTY_SUPPORT_PREFS,
  NORTH_STAR_ID,
  applySupportOverrides,
  buildIdentityGraph,
  classifyIdentityArchetype,
  computeArcControlPoint,
  edgeKey,
  hasCustomSupportPrefs,
  hitTestNode,
  inferSupportLinks,
  placeLabelRect,
  projectPoint3D,
  roleNodeId,
  sampleBezier3D,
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
});
