import { api } from "@/lib/api-client";

/** The user's mission and vision. Before the first save every field is "" and `updated_at` is null. */
export interface CompassData {
  mission: string;
  vision: string;
  vision_horizon: string;
  updated_at: string | null;
}

export type CompassChange = Partial<Pick<CompassData, "mission" | "vision" | "vision_horizon">>;

/**
 * An identity (stored as a persona). `stream` is the slug of the block it works in, or null. `one_thing` is its Super Objective,
 * `eventually` where it is heading someday.
 */
export interface RoleData {
  id: number;
  name: string;
  color: string;
  stream: string | null;
  domain: string;
  eventually: string;
  one_thing: string | null;
  arabic_name: string;
  order?: number;
}

export type RoleChange = Partial<Pick<RoleData, "name" | "domain" | "eventually" | "one_thing" | "arabic_name" | "stream" | "color">>;
export type RoleCreate = Pick<RoleData, "name"> & Partial<Pick<RoleData, "domain" | "eventually" | "one_thing" | "stream" | "color">>;

export interface ValueData {
  id: number;
  name: string;
  arabic: string;
}

export const compassApi = {
  get: () => api.get<CompassData>("/compass"),
  put: (change: CompassChange) => api.put<CompassData>("/compass", change),
  values: () => api.get<ValueData[]>("/principles"),
  roles: () => api.get<RoleData[]>("/personas"),
  setRoleStream: (id: number, stream: string | null) => api.patch<RoleData>(`/personas/${id}`, { stream }),
  updateRole: (id: number, patch: RoleChange) => api.patch<RoleData>(`/personas/${id}`, patch),
  /** `domain` is required by the API: it defaults to the name. */
  createRole: (body: RoleCreate) => api.post<RoleData>("/personas", { ...body, domain: body.domain?.trim() || body.name }),
  deleteRole: (id: number) => api.delete<void>(`/personas/${id}`),
  reorderRoles: (ids: number[]) => api.post<void>("/personas/reorder", { ids }),
};
