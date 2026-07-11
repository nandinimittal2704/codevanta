import { useEffect, useRef } from "react";
import Editor from "@monaco-editor/react";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { MonacoBinding } from "y-monaco";
import { forkFromShared, mergeIntoShared } from "../lib/soloModeSync";
import "./collaborative-cursor.css";

const CollaborativeEditor = ({
  language = "javascript",
  value = "",
  onChange,
  sessionId,
  userId,
  userName,
  allowRemoteEditing = true,
  ...editorProps
}) => {
  const editorRef = useRef(null);
  const providerRef = useRef(null);
  const bindingRef = useRef(null);
  const ydocRef = useRef(null);
  const yTextRef = useRef(null);
  const isSyncedRef = useRef(false);
  const lastValueRef = useRef(null);
  
  // Track mode state
  const isSoloModeRef = useRef(!allowRemoteEditing);
  
  // For Solo mode: local document that syncs TO shared but not FROM shared
  const localDocRef = useRef(null);
  const localTextRef = useRef(null);
  const localBindingRef = useRef(null);
  const syncObserverRef = useRef(null);

  const handleEditorDidMount = (editor, monaco) => {
    editorRef.current = editor;

    // If no sessionId, use regular editor without collaboration
    if (!sessionId) {
      return;
    }

    try {
      const model = editorRef.current.getModel();
      
      // ============================================
      // SHARED DOCUMENT (connected to WebSocket)
      // ============================================
      const ydoc = new Y.Doc();
      ydocRef.current = ydoc;
      const yText = ydoc.getText("monaco");
      yTextRef.current = yText;


      // Connect to WebSocket server
      // Use environment variable for production, fallback to localhost for development
      const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const isDevelopment = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
      
      let wsUrl;
      if (import.meta.env.VITE_YJS_WS_URL) {
        // Use explicit WebSocket URL from environment variable
        wsUrl = `${import.meta.env.VITE_YJS_WS_URL}/yjs`;
      } else if (isDevelopment) {
        // Development: connect to localhost
        wsUrl = `${wsProtocol}//localhost:3000/yjs`;
      } else {
        // Production fallback: use current hostname
        wsUrl = `${wsProtocol}//${window.location.hostname}/yjs`;
      }
      
      const provider = new WebsocketProvider(wsUrl, `session-${sessionId}`, ydoc);
      providerRef.current = provider;

      // Set user awareness information
      provider.awareness.setLocalStateField("user", {
        name: userName || "Anonymous",
        color: generateUserColor(userId),
        userId: userId,
        allowRemoteEditing: allowRemoteEditing,
      });

      // ============================================
      // LOCAL DOCUMENT (for Solo mode editing)
      // ============================================
      const localDoc = new Y.Doc();
      localDocRef.current = localDoc;
      const localText = localDoc.getText("monaco");
      localTextRef.current = localText;

      // Initialize local content after initial sync to avoid interleaving

      // ============================================
      // SETUP BINDINGS BASED ON MODE
      // ============================================
      
      if (allowRemoteEditing) {
        // LIVE MODE: Bind editor to shared document
        const binding = new MonacoBinding(
          yText,
          model,
          new Set([editor]),
          provider.awareness
        );
        bindingRef.current = binding;
        console.log("🟢 Starting in Live mode");
      } else {
        // SOLO MODE: Bind editor to local document
        const localBinding = new MonacoBinding(
          localText,
          model,
          new Set([editor]),
          null // No awareness = no remote cursors
        );
        localBindingRef.current = localBinding;
        
        // Setup one-way sync: local -> shared
        setupLocalToSharedSync();
        console.log("🔴 Starting in Solo mode");
      }

      // Sync changes to parent component
      yText.observe(() => {
        if (!onChange || isSoloModeRef.current) return;
        const nextValue = yText.toString();
        if (lastValueRef.current === nextValue) return;
        lastValueRef.current = nextValue;
        onChange(nextValue);
      });

      localText.observe(() => {
        if (!onChange || !isSoloModeRef.current) return;
        const nextValue = localText.toString();
        if (lastValueRef.current === nextValue) return;
        lastValueRef.current = nextValue;
        onChange(nextValue);
      });

      provider.on("status", (event) => {
        console.log("Y.js WebSocket status:", event.status);
      });

      provider.on("sync", (isSynced) => {
        if (!isSynced || isSyncedRef.current) return;
        isSyncedRef.current = true;

        const sharedContent = yText.toString();

        if (!sharedContent && value) {
          ydoc.transact(() => {
            yText.insert(0, value);
          }, "init");
        }

        // Fork the local (Solo mode) document from the shared document's
        // CURRENT CRDT state — not a text snapshot — so a later merge
        // back into the shared doc (see soloModeSync.js) is a genuine
        // CRDT merge that can't clobber a concurrent edit, instead of a
        // blind full-document overwrite.
        forkFromShared(localDoc, ydoc, "fork-init");
        lastValueRef.current = yText.toString();
      });

      // Function to setup one-way sync from local to shared
      function setupLocalToSharedSync() {
        // Watch local document for changes and push to shared
        const observer = (event, transaction) => {
          // Only sync if we're in solo mode and this is a local change
          if (isSoloModeRef.current && transaction.local) {
            mergeIntoShared(ydoc, localDoc, "solo-sync");
          }
        };

        localText.observe(observer);
        syncObserverRef.current = observer;
      }

    } catch (error) {
      console.error("Error setting up collaborative editing:", error);
    }
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (bindingRef.current) {
        bindingRef.current.destroy();
      }
      if (localBindingRef.current) {
        localBindingRef.current.destroy();
      }
      if (providerRef.current) {
        providerRef.current.destroy();
      }
      if (ydocRef.current) {
        ydocRef.current.destroy();
      }
      if (localDocRef.current) {
        localDocRef.current.destroy();
      }
    };
  }, []);

  // Handle Live/Solo mode toggle
  useEffect(() => {
    const provider = providerRef.current;
    const editor = editorRef.current;
    const yText = yTextRef.current;
    const localText = localTextRef.current;
    const ydoc = ydocRef.current;
    const localDoc = localDocRef.current;
    
    if (!provider || !sessionId || !editor || !yText || !localText) {
      return;
    }

    const wasInSoloMode = isSoloModeRef.current;
    const isNowInSoloMode = !allowRemoteEditing;
    
    // Update awareness
    provider.awareness.setLocalStateField("user", {
      name: userName || "Anonymous",
      color: generateUserColor(userId),
      userId: userId,
      allowRemoteEditing: allowRemoteEditing,
    });
    
    // Skip if mode hasn't changed
    if (wasInSoloMode === isNowInSoloMode) {
      return;
    }
    
    isSoloModeRef.current = isNowInSoloMode;
    const model = editor.getModel();

    if (isNowInSoloMode) {
      // ============================================
      // SWITCHING TO SOLO MODE
      // ============================================
      console.log("🔴 Switching to Solo mode");
      
      // Destroy shared binding
      if (bindingRef.current) {
        bindingRef.current.destroy();
        bindingRef.current = null;
      }
      
      // Fork the local doc from the shared doc's CURRENT CRDT state (not
      // a text snapshot) — safe to call every time Solo mode is
      // (re-)entered, since Yjs's idempotent apply means this just
      // catches localDoc up to the latest shared content without
      // duplicating anything already present.
      forkFromShared(localDoc, ydoc, "fork-from-shared");

      // Create local binding
      const localBinding = new MonacoBinding(
        localText,
        model,
        new Set([editor]),
        null
      );
      localBindingRef.current = localBinding;

      // Setup one-way sync: local -> shared
      if (!syncObserverRef.current) {
        const observer = (event, transaction) => {
          if (isSoloModeRef.current && transaction.local) {
            mergeIntoShared(ydoc, localDoc, "solo-sync");
          }
        };
        localText.observe(observer);
        syncObserverRef.current = observer;
      }
      
    } else {
      // ============================================
      // SWITCHING TO LIVE MODE
      // ============================================
      console.log("🟢 Switching to Live mode");

      // Destroy local binding
      if (localBindingRef.current) {
        localBindingRef.current.destroy();
        localBindingRef.current = null;
      }

      // Merge the local doc's final state into the shared document via a
      // genuine CRDT merge, not a full overwrite — any edit another live
      // participant made elsewhere in the document while this user was
      // in Solo mode survives (see soloModeSync.js's doc comments for
      // why a naive overwrite, or even a naive text diff, can't
      // guarantee that but a real CRDT-state merge can).
      mergeIntoShared(ydoc, localDoc, "mode-switch");
      
      // Create shared binding
      const binding = new MonacoBinding(
        yText,
        model,
        new Set([editor]),
        provider.awareness
      );
      bindingRef.current = binding;
    }

  }, [allowRemoteEditing, sessionId, userId, userName]);

  const editorValueProps = sessionId ? { defaultValue: value } : { value };

  return (
    <div className={!allowRemoteEditing ? "hide-remote-cursors" : ""} style={{ height: '100%' }}>
      <Editor
        language={language}
        {...editorValueProps}
        onMount={handleEditorDidMount}
        theme="vs-dark"
        options={{
          minimap: { enabled: false },
          fontSize: 14,
          lineNumbers: "on",
          scrollBeyondLastLine: false,
          automaticLayout: true,
          ...editorProps.options,
        }}
        {...editorProps}
      />
    </div>
  );
};

// Generate a consistent color for each user based on their ID
const generateUserColor = (userId) => {
  if (!userId) return "#" + Math.floor(Math.random() * 16777215).toString(16);
  
  const colors = [
    "#FF6B6B", // red
    "#4ECDC4", // teal
    "#45B7D1", // blue
    "#FFA07A", // salmon
    "#98D8C8", // mint
    "#F7DC6F", // yellow
    "#BB8FCE", // purple
    "#85C1E2", // light blue
    "#F8B739", // orange
    "#52C41A", // green
  ];
  
  // Use userId to consistently pick a color
  const hash = userId.split("").reduce((acc, char) => {
    return char.charCodeAt(0) + ((acc << 5) - acc);
  }, 0);
  
  return colors[Math.abs(hash) % colors.length];
};

export default CollaborativeEditor;