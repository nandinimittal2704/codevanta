// Tests for the Solo-mode <-> shared-document CRDT merge — run with:
//   node --test src/lib/__tests__/soloModeSync.test.js
// No React, no DOM: this only touches `yjs` objects directly.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { forkFromShared, mergeIntoShared } from "../soloModeSync.js";

test("forkFromShared: local doc picks up the shared doc's current content", () => {
  const ydoc = new Y.Doc();
  const yText = ydoc.getText("monaco");
  ydoc.transact(() => yText.insert(0, "hello world"));

  const localDoc = new Y.Doc();
  forkFromShared(localDoc, ydoc);

  assert.equal(localDoc.getText("monaco").toString(), "hello world");
});

test("forkFromShared: calling it twice does not duplicate content", () => {
  const ydoc = new Y.Doc();
  const yText = ydoc.getText("monaco");
  ydoc.transact(() => yText.insert(0, "hello"));

  const localDoc = new Y.Doc();
  forkFromShared(localDoc, ydoc);
  forkFromShared(localDoc, ydoc); // re-entering Solo mode a second time

  assert.equal(localDoc.getText("monaco").toString(), "hello");
});

test("forkFromShared: re-forking picks up NEW shared content since the last fork", () => {
  const ydoc = new Y.Doc();
  const yText = ydoc.getText("monaco");
  ydoc.transact(() => yText.insert(0, "hello"));

  const localDoc = new Y.Doc();
  forkFromShared(localDoc, ydoc);

  ydoc.transact(() => yText.insert(5, " world")); // someone else edits the shared doc
  forkFromShared(localDoc, ydoc); // Solo user re-enters Solo mode

  assert.equal(localDoc.getText("monaco").toString(), "hello world");
});

test("mergeIntoShared: a Solo edit is applied to the shared doc", () => {
  const ydoc = new Y.Doc();
  const yText = ydoc.getText("monaco");
  ydoc.transact(() => yText.insert(0, "hello"));

  const localDoc = new Y.Doc();
  forkFromShared(localDoc, ydoc);
  const localText = localDoc.getText("monaco");
  localDoc.transact(() => localText.insert(5, " world"));

  mergeIntoShared(ydoc, localDoc, "solo-sync");

  assert.equal(yText.toString(), "hello world");
});

// THE regression test for the actual bug: a concurrent edit made by
// ANOTHER participant, in a completely different part of the document,
// while this user was in Solo mode, must survive the merge — the
// original implementation's full delete(0,len)+insert(0,text) would
// have destroyed it outright.
test("mergeIntoShared: preserves a concurrent edit made elsewhere by another participant", () => {
  const ydoc = new Y.Doc();
  const yText = ydoc.getText("monaco");
  ydoc.transact(() => yText.insert(0, "line1\nline2\nline3"));

  // Solo user forks off at this point and starts editing line1.
  const localDoc = new Y.Doc();
  forkFromShared(localDoc, ydoc);
  const localText = localDoc.getText("monaco");
  localDoc.transact(() => {
    localText.insert(0, "EDITED-"); // "EDITED-line1\nline2\nline3"
  });

  // Meanwhile, ANOTHER live participant edits line3 directly on the
  // shared doc — the Solo user's local buffer has no idea this happened.
  ydoc.transact(() => {
    const idx = yText.toString().indexOf("line3");
    yText.delete(idx, "line3".length);
    yText.insert(idx, "line3-CHANGED-BY-OTHER-USER");
  }, "other-user");

  // The Solo user now switches back to Live mode, merging their local
  // edit back in.
  mergeIntoShared(ydoc, localDoc, "mode-switch");

  const result = yText.toString();
  assert.ok(
    result.includes("EDITED-line1"),
    `expected the Solo user's own edit to be present, got: ${result}`
  );
  assert.ok(
    result.includes("line3-CHANGED-BY-OTHER-USER"),
    `expected the OTHER participant's concurrent edit to survive the merge, got: ${result}`
  );
});

// A second variant of the same regression test, with edits on both
// "sides" of the document simultaneously — the harder case a simple
// string diff (the first, discarded fix attempt) could not actually
// solve, but a real CRDT state merge does.
test("mergeIntoShared: preserves concurrent edits on both ends of the document", () => {
  const ydoc = new Y.Doc();
  const yText = ydoc.getText("monaco");
  ydoc.transact(() => yText.insert(0, "AAAA-BBBB-CCCC"));

  const localDoc = new Y.Doc();
  forkFromShared(localDoc, ydoc);
  const localText = localDoc.getText("monaco");
  // Solo user edits the START.
  localDoc.transact(() => {
    localText.delete(0, 4);
    localText.insert(0, "ZZZZ");
  });

  // Another live participant concurrently edits the MIDDLE, on the
  // actual shared doc, unbeknownst to the Solo user's local buffer.
  ydoc.transact(() => {
    const idx = yText.toString().indexOf("BBBB");
    yText.delete(idx, 4);
    yText.insert(idx, "YYYY");
  }, "other-user");

  mergeIntoShared(ydoc, localDoc, "mode-switch");

  const result = yText.toString();
  assert.ok(result.startsWith("ZZZZ"), `expected Solo user's start edit, got: ${result}`);
  assert.ok(result.includes("YYYY"), `expected other participant's middle edit to survive, got: ${result}`);
  assert.ok(result.endsWith("CCCC"), `expected untouched end to survive, got: ${result}`);
});

test("mergeIntoShared: re-merging the same local state twice does not corrupt or duplicate content", () => {
  const ydoc = new Y.Doc();
  const yText = ydoc.getText("monaco");
  ydoc.transact(() => yText.insert(0, "hello"));

  const localDoc = new Y.Doc();
  forkFromShared(localDoc, ydoc);
  const localText = localDoc.getText("monaco");
  localDoc.transact(() => localText.insert(5, " world"));

  mergeIntoShared(ydoc, localDoc, "solo-sync");
  const afterFirst = yText.toString();

  mergeIntoShared(ydoc, localDoc, "solo-sync"); // merge the identical state again

  assert.equal(afterFirst, "hello world");
  assert.equal(
    yText.toString(),
    afterFirst,
    "re-merging identical state must not change or duplicate content"
  );
});
