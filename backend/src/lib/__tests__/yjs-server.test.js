// Integration tests for yjs-server.js — run with:
//   node --test src/lib/__tests__/yjs-server.test.js
//
// These spin up a REAL http server + the real startYjsServer(), and connect
// REAL y-websocket clients over an actual socket (loopback), so the awareness
// broadcast fix and multi-client convergence are exercised end to end rather
// than mocked.
//
// No real MongoDB is used. mongoose.set('bufferCommands', false) makes any
// query issued without an active connection reject immediately instead of
// buffering forever — persistState/loadPersistedState in yjs-server.js
// already catch that and fail open (this is the same "fail open, not
// closed" path they'd take on a real Mongo outage), so persistence just
// becomes a no-op for these tests instead of requiring a live database.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { WebSocket } from "ws";
import { startYjsServer } from "../yjs-server.js";

mongoose.set("bufferCommands", false);

function startServer() {
  return new Promise((resolve) => {
    const httpServer = http.createServer();
    startYjsServer(httpServer);
    httpServer.listen(0, "127.0.0.1", () => resolve(httpServer));
  });
}

function connectClient(port, room, ydoc) {
  const provider = new WebsocketProvider(`ws://127.0.0.1:${port}/yjs`, room, ydoc, {
    WebSocketPolyfill: WebSocket,
  });
  return provider;
}

function waitForSync(provider) {
  return new Promise((resolve) => {
    if (provider.synced) return resolve();
    provider.once("sync", () => resolve());
  });
}

function waitForText(yText, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    if (predicate(yText.toString())) return resolve(yText.toString());
    const timer = setTimeout(() => {
      yText.unobserve(check);
      reject(new Error(`timed out waiting for condition; last value: ${JSON.stringify(yText.toString())}`));
    }, timeoutMs);
    function check() {
      if (predicate(yText.toString())) {
        clearTimeout(timer);
        yText.unobserve(check);
        resolve(yText.toString());
      }
    }
    yText.observe(check);
  });
}

test("two real clients converge on the same content after concurrent edits", async () => {
  const httpServer = await startServer();
  const port = httpServer.address().port;
  const room = `test-room-${port}-a`;

  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const providerA = connectClient(port, room, docA);
  const providerB = connectClient(port, room, docB);

  try {
    await Promise.all([waitForSync(providerA), waitForSync(providerB)]);

    const textA = docA.getText("monaco");
    const textB = docB.getText("monaco");

    docA.transact(() => textA.insert(0, "hello "));
    docB.transact(() => textB.insert(0, "world "));

    await waitForText(textA, (v) => v.length >= "hello world ".length);
    await waitForText(textB, (v) => v.length >= "hello world ".length);

    assert.equal(textA.toString(), textB.toString(), "both clients must converge on identical content");
    assert.ok(textA.toString().includes("hello"));
    assert.ok(textA.toString().includes("world"));
  } finally {
    providerA.destroy();
    providerB.destroy();
    docA.destroy();
    docB.destroy();
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

// Regression test for the awareness-broadcast bug: previously this threw
// (iterating numeric client IDs and calling .send() on them) as soon as a
// second participant had awareness state, silently killing cursor/presence
// broadcasting. This test fails if that code path throws or if peers never
// receive each other's awareness state.
test("awareness updates broadcast to other connections without throwing (2+ clients)", async () => {
  const httpServer = await startServer();
  const port = httpServer.address().port;
  const room = `test-room-${port}-b`;

  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const providerA = connectClient(port, room, docA);
  const providerB = connectClient(port, room, docB);

  try {
    await Promise.all([waitForSync(providerA), waitForSync(providerB)]);

    providerA.awareness.setLocalStateField("user", { name: "Alice" });
    providerB.awareness.setLocalStateField("user", { name: "Bob" });

    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("timed out waiting for awareness state to propagate")),
        3000
      );
      const check = () => {
        const states = Array.from(providerB.awareness.getStates().values());
        if (states.some((s) => s.user?.name === "Alice")) {
          clearTimeout(timer);
          resolve();
        }
      };
      providerB.awareness.on("change", check);
      check();
    });

    const statesSeenByB = Array.from(providerB.awareness.getStates().values());
    assert.ok(
      statesSeenByB.some((s) => s.user?.name === "Alice"),
      "client B should see client A's awareness state"
    );
  } finally {
    providerA.destroy();
    providerB.destroy();
    docA.destroy();
    docB.destroy();
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

// An offline client (disconnected provider, still editing its local Y.Doc)
// must merge back in cleanly on reconnect without losing edits made by
// other participants while it was gone.
test("an offline-then-reconnecting client merges its edits without losing others' concurrent edits", async () => {
  const httpServer = await startServer();
  const port = httpServer.address().port;
  const room = `test-room-${port}-c`;

  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const providerA = connectClient(port, room, docA);
  const providerB = connectClient(port, room, docB);

  try {
    await Promise.all([waitForSync(providerA), waitForSync(providerB)]);

    const textA = docA.getText("monaco");
    const textB = docB.getText("monaco");
    docA.transact(() => textA.insert(0, "base-"));
    await waitForText(textB, (v) => v === "base-");

    // A goes offline and keeps editing locally.
    providerA.disconnect();
    docA.transact(() => textA.insert(textA.length, "offline-edit-"));

    // Meanwhile B (still connected) edits too.
    docB.transact(() => textB.insert(0, "live-edit-"));
    await waitForText(textB, (v) => v.startsWith("live-edit-base-"));

    // A reconnects; its offline edit should merge in without erasing B's.
    providerA.connect();
    await waitForSync(providerA);
    await waitForText(textA, (v) => v.includes("live-edit-") && v.includes("offline-edit-"));

    const finalA = textA.toString();
    assert.ok(finalA.includes("live-edit-"), `expected B's concurrent edit to survive, got: ${finalA}`);
    assert.ok(finalA.includes("offline-edit-"), `expected A's offline edit to survive, got: ${finalA}`);

    await waitForText(textB, (v) => v.includes("offline-edit-"));
    assert.equal(textA.toString(), textB.toString(), "both clients must reconverge after reconnect");
  } finally {
    providerA.destroy();
    providerB.destroy();
    docA.destroy();
    docB.destroy();
    await new Promise((resolve) => httpServer.close(resolve));
  }
});
