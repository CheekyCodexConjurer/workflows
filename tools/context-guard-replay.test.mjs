import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";

import {
  countRequestItems,
  selectCompactionSegments,
  surfaceBalance,
} from "../plugins/dsh-context-guard/index.mjs";

/**
 * Replay the real session that died with
 *   "conversation history exceeds the allowed input item limit (1002 > 1000 items)"
 * through the plugin, using its actual logged surface. This is the behavioural
 * evidence that the item budget is measured and segmented correctly on a shape
 * the plugin did not invent.
 */
const LOG =
  "C:\\Users\\mathe\\.dsh\\sessions\\--E-Repositories-workflows--\\session-08d960f5-7f8e-46bf-bd84-563e3851a756\\session.v4.jsonl.zstd";
const STOP_BEFORE_SEQ = 2982;

/** Decode a concatenated-frame zstd log into its JSON events. */
function readEvents(path) {
  const buffer = fs.readFileSync(path);
  const magic = 0xfd2fb528;
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    assert.equal(buffer.readUInt32LE(offset), magic, "zstd frame magic");
    offset += 4;
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 32) !== 0;
    const checksum = (descriptor & 4) !== 0;
    const dictionaryFlag = descriptor & 3;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes =
      contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    for (;;) {
      const header = buffer.readUIntLE(offset, 3);
      offset += 3;
      const last = (header & 1) !== 0;
      const blockType = (header >>> 1) & 3;
      const blockSize = header >>> 3;
      offset += blockType === 1 ? 1 : blockSize;
      if (last) break;
    }
    if (checksum) offset += 4;
    frames.push({ start, end: offset });
  }
  const events = [];
  for (const { start, end } of frames) {
    const text = zlib.zstdDecompressSync(buffer.subarray(start, end)).toString("utf8");
    for (const line of text.split("\n")) if (line.trim()) events.push(JSON.parse(line));
  }
  return events;
}

/** Rebuild the derived surface as of a sequence boundary. */
function surfaceAt(events, stopBefore) {
  const surface = [];
  for (const event of events.slice(1)) {
    if (event.seq >= stopBefore) break;
    const op = event.surfaceOp;
    if (!op) continue;
    if (op === "append") {
      surface.push(event);
      continue;
    }
    const startIndex = surface.findIndex((node) => node.seq === op.startSeq);
    const endIndex = surface.findIndex((node) => node.seq === op.endSeq);
    if (startIndex >= 0 && endIndex >= startIndex) {
      surface.splice(startIndex, endIndex - startIndex + 1, event);
    }
  }
  return surface;
}

/**
 * A session-shaped view over the replayed surface.
 *
 * `surface.nodes` and `eventAt` read the live array on every call, because a
 * replacement mutates it in place: a snapshot would hand the next selection a
 * stale node list and mask a real bug in either side.
 */
function sessionOver(surface, tools) {
  return {
    surface: {
      get nodes() {
        return surface.map((event) => event.seq);
      },
    },
    eventAt: (seq) => surface.find((event) => event.seq === seq),
    deriveEventMessage: (event) => event.data?.message ?? event.data ?? null,
    requestHeader: () => ({ tools }),
  };
}

/** Apply one span replacement the way the compaction engine does: N nodes -> 1. */
function replaceSpan(surface, span) {
  const startIndex = surface.findIndex((node) => node.seq === span.start);
  const endIndex = surface.findIndex((node) => node.seq === span.end);
  assert.ok(startIndex >= 0 && endIndex >= startIndex, "span must exist on the surface");
  const summary = {
    seq: Math.max(...surface.map((node) => node.seq)) + 1,
    type: "user/message",
    data: { role: "user", content: [{ type: "text", text: "<compacted-summary>" }] },
  };
  surface.splice(startIndex, endIndex - startIndex + 1, summary);
}

test("real session: the measured item count is a conservative over-estimate", () => {
  const events = readEvents(LOG);
  const surface = surfaceAt(events, STOP_BEFORE_SEQ);
  const tools = events.find((event) => event.type === "request/header" && event.seq === 525)
    .data.header.tools;
  const session = sessionOver(surface, tools);

  const items = countRequestItems(session);
  const gatewayReported = 1002;

  assert.equal(surface.length, 948, "the logged surface at the failure");
  assert.equal(tools.length, 82, "the logged tool schemas");
  assert.equal(items, surface.length + tools.length, "messages plus tool schemas");
  assert.ok(
    items >= gatewayReported,
    `local count ${items} must not under-report the gateway's ${gatewayReported}`
  );
});

test("real session: segmented compaction reaches the target without breaking pairs", () => {
  const events = readEvents(LOG);
  const surface = surfaceAt(events, STOP_BEFORE_SEQ);
  const tools = events.find((event) => event.type === "request/header" && event.seq === 525)
    .data.header.tools;
  const session = sessionOver(surface, tools);

  const target = 450;
  const maxSpanItems = 400;
  const maxSegments = 6;
  const before = countRequestItems(session);
  const headSeq = surface[0].seq;

  let segments = 0;
  while (segments < maxSegments) {
    const current = countRequestItems(session);
    if (current <= target) break;
    const [span] = selectCompactionSegments(session, {
      targetItems: target,
      maxSpanItems,
      maxSegments,
    });
    if (span === undefined) break;

    const balance = surfaceBalance(session);
    const startIndex = session.surface.nodes.indexOf(span.start);
    const endIndex = session.surface.nodes.indexOf(span.end);
    const width = endIndex - startIndex + 1;

    assert.ok(width <= maxSpanItems, `span width ${width} exceeds ${maxSpanItems}`);
    assert.ok(balance[startIndex], "span starts on a pairing-balanced cut");
    assert.ok(balance[endIndex + 1], "span ends on a pairing-balanced cut");
    assert.notEqual(span.start, headSeq, "the system head is never compacted");

    replaceSpan(surface, span);
    segments += 1;
  }

  const after = countRequestItems(session);

  assert.ok(segments > 0, "the real history is above the target and must be compacted");
  assert.ok(
    after < before,
    `items must drop (before ${before}, after ${after})`
  );
  assert.ok(
    after <= gatewayLimitWithHeadroom(target),
    `after ${after} must land at or below the ${target}-item target`
  );
  assert.equal(surface[0].seq, headSeq, "the system head survives in place");
});

/** The target plus the tool schemas the session always carries. */
function gatewayLimitWithHeadroom(target) {
  // countRequestItems includes the 82 tool schemas, so the target already does.
  return target;
}

