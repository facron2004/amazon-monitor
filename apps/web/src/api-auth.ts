import type { SessionContext, User, UserRole } from "@amazon-monitor/shared";
import { request } from "./api-base";

export interface LoginResponse {
  expiresAt: string;
  context: SessionContext;
}

export interface CreateUserInput {
  username: string;
  password: string;
  role: UserRole;
  displayName?: string | null;
  email?: string | null;
}

export interface UpdateUserInput {
  role?: UserRole;
  displayName?: string | null;
  email?: string | null;
  status?: User["status"];
  password?: string;
}

export async function login(username: string, password: string): Promise<LoginResponse> {
  return request<LoginResponse>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password })
  });
}

export interface BootstrapStatus {
  available: boolean;
  setupTokenRequired: boolean;
  setupTokenConfigured: boolean;
}

export async function registerBootstrapAdmin(
  username: string,
  password: string,
  setupToken?: string
): Promise<LoginResponse> {
  return request<LoginResponse>("/api/auth/register-first-user", {
    method: "POST",
    body: JSON.stringify({ username, password }),
    ...(setupToken?.trim() ? { headers: { "x-amazon-monitor-setup-token": setupToken.trim() } } : {})
  });
}

export async function fetchBootstrapStatus(): Promise<BootstrapStatus> {
  return request<BootstrapStatus>("/api/auth/bootstrap-status");
}

export async function logout(): Promise<void> {
  await request<void>("/api/auth/logout", {
    method: "POST"
  });
}

export async function fetchMe(): Promise<SessionContext> {
  return request<SessionContext>("/api/auth/me");
}

export function listUsers(): Promise<User[]> {
  return request<User[]>("/api/users");
}

export function createUser(input: CreateUserInput): Promise<User> {
  return request<User>("/api/users", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function updateUser(id: number, input: UpdateUserInput): Promise<User> {
  return request<User>(`/api/users/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input)
  });
}
