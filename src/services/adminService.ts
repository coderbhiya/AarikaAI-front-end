import axios from "axios";

const API_URL = process.env.NEXT_PUBLIC_API_BASE_URL;

// Dedicated axios instance for Admin requests
const adminAxios = axios.create({
  baseURL: `${API_URL}/admin`,
  headers: {
    "Content-Type": "application/json",
  },
});

// Request interceptor to attach the admin token
adminAxios.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem("adminToken");
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response interceptor to handle admin-specific errors (e.g., unauthorized)
adminAxios.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response && error.response.status === 401) {
      localStorage.removeItem("adminToken");
      localStorage.removeItem("adminUser");
      if (typeof window !== "undefined" && window.location.pathname.startsWith("/admin")) {
        window.location.reload();
      }
    }
    return Promise.reject(error);
  }
);

export const adminLogin = async (email: string, password: string) => {
  const response = await adminAxios.post("/login", { email, password });
  if (response.data.success && response.data.token) {
    localStorage.setItem("adminToken", response.data.token);
    localStorage.setItem("adminUser", JSON.stringify(response.data.admin));
  }
  return response.data;
};

export const adminRegister = async (data: any) => {
  const response = await adminAxios.post("/register", data);
  return response.data;
};

export const getDashboardStats = async () => {
  const response = await adminAxios.get("/dashboard/stats");
  return response.data.stats;
};

// Product metrics: repeat interviews, upgrade funnel, feature usage (backend services/productMetrics.js)
export interface ProductMetrics {
  window: { days: number; since: string; segment: "all" | "fresher" };
  signups: number;
  activeUsers: number;
  repeatInterviews: { triedFirstInterview: number; finishedOne: number; cameBackForSecond: number; repeatRate: number | null };
  upgradeFunnel: {
    freeUsersWhoInterviewed: number;
    hitMonthlyLimit: number;
    viewedPlans: number;
    paid: number;
    viewedPlansRate: number | null;
    paidRate: number | null;
  };
  featureUsage: { feature: string; users: number; views: number; shareOfActive: number | null }[];
  unusedFeatures: string[];
}

export const getProductMetrics = async (days: 7 | 30 | 90 = 30, segment: "all" | "fresher" = "fresher"): Promise<ProductMetrics> => {
  const response = await adminAxios.get("/analytics/product", { params: { days, segment } });
  return response.data.data;
};

// Token usage analytics (overall + per-user LLM token consumption)
export const getTokenUsage = async (period: "7d" | "30d" | "90d" | "all" = "30d") => {
  const response = await adminAxios.get("/token-usage", { params: { period } });
  return response.data;
};

// User-wise token usage: paginated + searchable list of all users by token spend
export const getTokenUsageByUser = async (
  params: { period?: string; page?: number; limit?: number; search?: string } = {}
) => {
  const { period = "30d", page = 1, limit = 15, search = "" } = params;
  const response = await adminAxios.get("/token-usage/users", {
    params: { period, page, limit, search },
  });
  return response.data;
};

// Drill-down: a single user's token breakdown (by feature, model, day)
export const getUserTokenBreakdown = async (userId: number, period: string = "30d") => {
  const response = await adminAxios.get(`/token-usage/users/${userId}`, { params: { period } });
  return response.data;
};

export const getUsers = async (page = 1, limit = 10, search = "", status = "") => {
  const response = await adminAxios.get("/users", {
    params: { page, limit, search, status },
  });
  return response.data;
};

export const getUserById = async (id: string | number) => {
  const response = await adminAxios.get(`/users/${id}`);
  return response.data.user;
};

export const updateUser = async (id: string | number, data: any) => {
  const response = await adminAxios.put(`/users/${id}`, data);
  return response.data;
};

export const deleteUser = async (id: string | number) => {
  const response = await adminAxios.delete(`/users/${id}`);
  return response.data;
};

export const getPrompts = async (search = "") => {
  const response = await adminAxios.get("/prompts", { params: { search } });
  return response.data.prompts;
};

export const createPrompt = async (data: any) => {
  const response = await adminAxios.post("/prompts", data);
  return response.data;
};

export const updatePrompt = async (id: string | number, data: any) => {
  const response = await adminAxios.put(`/prompts/${id}`, data);
  return response.data;
};

export const deletePrompt = async (id: string | number) => {
  const response = await adminAxios.delete(`/prompts/${id}`);
  return response.data;
};

export const activatePrompt = async (id: string | number) => {
  const response = await adminAxios.put(`/prompts/${id}/activate`);
  return response.data;
};

export const getJobs = async (page = 1, limit = 10, search = "", status = "") => {
  const response = await adminAxios.get("/jobs", {
    params: { page, limit, search, status },
  });
  return response.data;
};

export const updateJobStatus = async (id: string | number, status: string) => {
  const response = await adminAxios.put(`/jobs/${id}`, { status });
  return response.data;
};

export const deleteJob = async (id: string | number) => {
  const response = await adminAxios.delete(`/jobs/${id}`);
  return response.data;
};

export const getSystemSettings = async () => {
  const response = await adminAxios.get("/settings");
  return response.data.settings;
};

export const updateSystemSettings = async (settings: any) => {
  const response = await adminAxios.put("/settings", { settings });
  return response.data;
};

export type PaymentSettings = {
  enabled: boolean;
  keyId: string;
  mode: "live" | "test" | null;
  hasSecret: boolean;
  secretLast4: string | null;
  source: "admin" | "env";
};

export const getPaymentSettings = async (): Promise<PaymentSettings> => {
  const response = await adminAxios.get("/payment-settings");
  return response.data.settings;
};

/** Leave keySecret empty to keep the saved one. */
export const updatePaymentSettings = async (body: { enabled: boolean; keyId: string; keySecret?: string }): Promise<PaymentSettings> => {
  const response = await adminAxios.put("/payment-settings", body);
  return response.data.settings;
};
