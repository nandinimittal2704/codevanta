import * as Y from "yjs";

// Merges localDoc's content into the shared Yjs document via a genuine
// CRDT state merge — not a text-level diff, and not a full delete+insert
// overwrite.
//
// THE BUG THIS FIXES: the original implementation did
//   yText.delete(0, yText.length); yText.insert(0, localContent);
// which replaces 100% of the shared document with whatever this one
// user's Solo-mode buffer contains. If a second participant was in Live
// mode and edited elsewhere in the document while this user was in Solo
// mode, that full overwrite silently discarded those edits — real data
// loss, and exactly what a CRDT is supposed to make impossible.
//
// THE FIX THAT DOESN'T ACTUALLY WORK (worth recording — this was my
// first attempt): diffing the two STRINGS by common prefix/suffix and
// patching only the differing span. This looks safer but isn't: if the
// Solo user's local buffer is unaware of the other participant's
// concurrent edit (which it always is — Solo mode doesn't receive
// remote updates by design), that edited region shows up as "different"
// between local and shared, falls inside the diffed span, and gets
// overwritten with the Solo user's STALE copy of it anyway. A
// string-level diff has no way to tell "this difference is because I
// want to change it" from "this difference is because someone else
// already changed it" — it isn't a merge, it's still an overwrite, just
// a smaller one.
//
// THE FIX THAT ACTUALLY WORKS: give localDoc genuine CRDT lineage with
// the shared doc, instead of seeding it from a plain-text snapshot.
// `Y.applyUpdate(localDoc, Y.encodeStateAsUpdate(ydoc))` copies the
// shared doc's actual CRDT structure (the same (clientID, clock)-
// identified operations) into localDoc, rather than re-typing the text
// as brand-new operations. Once localDoc and ydoc share that structural
// history, merging is exactly what Yjs is built for: applying
// localDoc's state back into ydoc only introduces the operations ydoc
// has never seen (the Solo user's actual new edits) — everything
// already common between them is recognized via Yjs's state-vector
// tracking and silently skipped, not duplicated. If ydoc ALSO received
// unrelated new operations from another live participant in the
// meantime, both sets of new operations reference the same shared
// ancestor structure, so Yjs's CRDT algorithm (YATA) deterministically
// interleaves them correctly — this is the actual offline-fork-merge
// use case CRDTs exist for.
//
// Call `forkFromShared` once when entering Solo mode (and it's safe to
// call again on every entry — Yjs's idempotent apply means re-forking
// from the current shared state just catches localDoc up, it never
// duplicates content). Call `mergeIntoShared` to push Solo edits back.
export function forkFromShared(localDoc, ydoc, origin = "fork-from-shared") {
  const sharedState = Y.encodeStateAsUpdate(ydoc);
  Y.applyUpdate(localDoc, sharedState, origin);
}

export function mergeIntoShared(ydoc, localDoc, origin = "solo-sync") {
  const localState = Y.encodeStateAsUpdate(localDoc);
  Y.applyUpdate(ydoc, localState, origin);
}
