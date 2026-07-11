import mongoose from "mongoose";

// Persists a Yjs document's CRDT state so collaborative editor content
// survives a server restart. Previously, yjs-server.js held every
// session's Y.Doc purely in an in-memory Map — restarting the backend
// (a deploy, a crash, a dyno recycle) silently wiped every in-progress
// collaborative session's code with no way to recover it.
//
// `state` stores the binary output of Y.encodeStateAsUpdate(doc), which
// captures the full CRDT state (not just the latest text, but the
// structure Yjs needs to keep merging future updates correctly). On
// server start, yjs-server.js loads this and calls Y.applyUpdate to
// restore the document before any client connects.
const yjsDocumentSchema = new mongoose.Schema(
  {
    docName: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    state: {
      type: Buffer,
      required: true,
    },
  },
  { timestamps: true }
);

const YjsDocument = mongoose.model("YjsDocument", yjsDocumentSchema);

export default YjsDocument;
