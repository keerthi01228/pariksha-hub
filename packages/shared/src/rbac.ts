import type express from "express";
import { hashPassword, verifyPassword } from "./auth";

export interface AuthUser {
  userId: string;
  email: string;
  fullName: string;
  role: string;
  institutionId?: string | null;
  isActive: boolean;
}

export type UserRole =
  | "Super Admin"
  | "Institution Admin"
  | "Exam Officer"
  | "Centre Administrator"
  | "Evaluator"
  | "Candidate";

export const ROLES: UserRole[] = [
  "Super Admin",
  "Institution Admin",
  "Exam Officer",
  "Centre Administrator",
  "Evaluator",
  "Candidate",
];

// Helper to check if user has permission or role
export function requireRole(allowedRoles: UserRole[]) {
  return async (req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> => {
    const user = (req as any).user as AuthUser | undefined;
    if (!user) {
      res.status(401).json({ error: "Unauthorized: authentication required" });
      return;
    }
    if (!user.isActive) {
      res.status(403).json({ error: "Forbidden: account is inactive" });
      return;
    }
    // Super Admin has access to everything
    if (user.role === "Super Admin" || allowedRoles.includes(user.role as UserRole)) {
      next();
      return;
    }
    res.status(403).json({ error: "Forbidden: insufficient permissions for role " + user.role });
  };
}
