/** Platform team roles and what each may change (everyone active can look at everything in the portal). */

export const PLATFORM_ROLES = [
  { role: "super_admin", label: "Super admin", note: "Everything, including the team" },
  { role: "admin", label: "Admin", note: "Restaurants, plans, announcements, billing, support logins" },
  { role: "billing", label: "Billing", note: "Invoices and payments" },
  { role: "support", label: "Support", note: "Support logins into restaurants" },
  { role: "viewer", label: "Viewer", note: "Look only" },
] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number]["role"];
export const isPlatformRole = (r: unknown): r is PlatformRole => PLATFORM_ROLES.some((x) => x.role === r);

export type PlatformPerm = "team" | "restaurants" | "plans" | "announcements" | "billing" | "support";

const CAN: Record<PlatformRole, PlatformPerm[]> = {
  super_admin: ["team", "restaurants", "plans", "announcements", "billing", "support"],
  admin: ["restaurants", "plans", "announcements", "billing", "support"],
  billing: ["billing"],
  support: ["support"],
  viewer: [],
};

export const roleCan = (role: PlatformRole | string, perm: PlatformPerm) => isPlatformRole(role) && CAN[role].includes(perm);
export const permsOf = (role: PlatformRole | string): Record<PlatformPerm, boolean> =>
  Object.fromEntries((["team", "restaurants", "plans", "announcements", "billing", "support"] as PlatformPerm[]).map((p) => [p, roleCan(role, p)])) as Record<PlatformPerm, boolean>;
