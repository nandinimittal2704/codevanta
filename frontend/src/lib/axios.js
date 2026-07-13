import axios from "axios";

const envApiUrl = import.meta.env.VITE_API_URL?.trim();
const isLocalhostUrl = /^(https?:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(envApiUrl || "");
const resolvedApiUrl = import.meta.env.PROD
  ? "/api"
  : envApiUrl && !isLocalhostUrl
    ? envApiUrl
    : typeof window !== "undefined"
      ? `${window.location.origin}/api`
      : "http://localhost:3000/api";

console.log("🔧 Resolved API base URL:", resolvedApiUrl);

const axiosInstance = axios.create({
  baseURL: resolvedApiUrl,
  withCredentials: true,
});

// Token will be set by AxiosProvider component
let getTokenFn = null;

export const setTokenGetter = (fn) => {
  getTokenFn = fn;
};

// Add request interceptor to include Clerk token
axiosInstance.interceptors.request.use(async (config) => {
  console.log("🚀 Request:", config.method?.toUpperCase(), config.baseURL + config.url);
  
  // Get the Clerk session token and add it to headers
  if (getTokenFn) {
    try {
      const token = await getTokenFn();
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
    } catch (error) {
      console.error("Error getting auth token:", error);
    }
  }
  
  return config;
});

export default axiosInstance;