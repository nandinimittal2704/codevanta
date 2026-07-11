import { StreamChat } from "stream-chat";
import { StreamClient } from "@stream-io/node-sdk";
import { ENV } from "./env.js";

const apiKey = ENV.STREAM_API_KEY;
const apiSecret = ENV.STREAM_API_SECRET;

if (!apiKey || !apiSecret) {
  console.error("STREAM_API_KEY or STREAM_API_SECRET is missing — chat/video-call features will be unavailable");
}

// Constructed lazily (on first use) rather than at module load: both SDKs
// throw immediately if apiSecret is undefined, which previously crashed the
// entire server on boot in any environment missing Stream credentials, even
// though chat/video calls are the only features that actually need them.
let _chatClient = null;
let _streamClient = null;

// Proxy `get` returns each property bound to the real client instance
// (rather than left to be called with the Proxy as `this`) because both
// SDKs store internal state in private class fields (#field) — invoking an
// unbound method with the Proxy as the receiver throws "Cannot read private
// member" the moment it touches one of those fields.
export const chatClient = new Proxy(
  {},
  {
    get(_target, prop) {
      if (!_chatClient) {
        if (!apiKey || !apiSecret) throw new Error("Stream chat is not configured (missing STREAM_API_KEY/STREAM_API_SECRET)");
        _chatClient = StreamChat.getInstance(apiKey, apiSecret);
      }
      const value = _chatClient[prop];
      return typeof value === "function" ? value.bind(_chatClient) : value;
    },
  }
);

export const streamClient = new Proxy(
  {},
  {
    get(_target, prop) {
      if (!_streamClient) {
        if (!apiKey || !apiSecret) throw new Error("Stream video is not configured (missing STREAM_API_KEY/STREAM_API_SECRET)");
        _streamClient = new StreamClient(apiKey, apiSecret);
      }
      const value = _streamClient[prop];
      return typeof value === "function" ? value.bind(_streamClient) : value;
    },
  }
);

export const upsertStreamUser = async (userData) => {
  try {
    await chatClient.upsertUser(userData);
    console.log("Stream user upserted successfully:", userData);
  } catch (error) {
    console.error("Error upserting Stream user:", error);
  }
};

export const deleteStreamUser = async (userId) => {
  try {
    await chatClient.deleteUser(userId);
    console.log("Stream user deleted successfully:", userId);
  } catch (error) {
    console.error("Error deleting the Stream user:", error);
  }
};