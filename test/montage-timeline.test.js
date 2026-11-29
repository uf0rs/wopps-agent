import assert from "node:assert/strict";
import test from "node:test";
import { buildTimeline, normalizeScenes } from "../montage/bin/lib/timeline.mjs";

test("a non-numeric duration falls back to the type default instead of poisoning frames", () => {
  const scenes = normalizeScenes(
    [
      { id: "s01", type: "statement", duration: "30s" },
      { id: "s02", type: "quote", duration: "" },
    ],
    30,
  );
  const timeline = buildTimeline(scenes, { fps: 30 });

  assert.ok(Number.isFinite(timeline.totalSeconds), "totalSeconds stays finite");
  assert.ok(Number.isFinite(timeline.totalFrames), "totalFrames stays finite");
  for (const scene of timeline.scenes) {
    assert.ok(Number.isFinite(scene.dur) && scene.dur > 0, `${scene.id} has a real duration`);
  }
});
