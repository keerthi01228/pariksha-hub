import { enqueueEvent, env, initService, withTx } from "@parikshahub/shared";

// Candidate & Payment service: applications, payments (EP-1 evidence model), allocation. Owns its own database and the `photos` bucket.
const ctx = await initService({
  service: "candidate-api",
  port: Number(env("PORT", "3001")),
  migrationsFolder: new URL("../drizzle", import.meta.url).pathname,
  exchange: "candidate.events",
  buckets: ["photos"],
});

// Payments callback endpoint for Scenario 1 (Duplicate Payment Callbacks)
// Implements idempotent ingestion, status validation, state transition model, and transactional outbox emission.
ctx.app.post("/payments/callbacks", async (req, res) => {
  const { reference, status, candidateId, amountMinor } = req.body ?? {};
  if (typeof reference !== "string" || typeof status !== "string") {
    res.status(400).json({ error: "reference and status required" });
    return;
  }

  try {
    const result = await withTx(ctx.pool, async (tx) => {
      // Check existing payment record
      const existingRes = await tx.query("select reference, candidate_id, amount_minor, status from payments where reference = $1 for update", [reference]);
      let currentStatus = "PENDING";
      const resolvedCandidateId = candidateId ?? (existingRes.rows.length > 0 ? existingRes.rows[0].candidate_id : "unknown");
      const resolvedAmountMinor = amountMinor ?? (existingRes.rows.length > 0 ? existingRes.rows[0].amount_minor : 0);

      if (existingRes.rows.length > 0) {
        currentStatus = existingRes.rows[0].status;
      } else {
        await tx.query(
          "insert into payments (reference, candidate_id, amount_minor, status) values ($1, $2, $3, $4)",
          [reference, resolvedCandidateId, resolvedAmountMinor, "PENDING"]
        );
      }

      // Valid terminal states or transitions: PENDING -> SUCCESS / FAILED
      // Out-of-order or duplicate handling: if already SUCCESS, ignore or remain SUCCESS.
      let newStatus = currentStatus;
      let statusChanged = false;

      if (currentStatus !== "SUCCESS" && currentStatus !== "FAILED") {
        if (status === "SUCCESS" || status === "FAILED") {
          newStatus = status;
          statusChanged = true;
        }
      } else if (currentStatus === "SUCCESS" && status === "FAILED") {
        // Conflicting callback evidence: once SUCCESS, terminal success cannot be downgraded by delayed failures.
        newStatus = "SUCCESS";
      } else {
        newStatus = status;
      }

      if (newStatus !== currentStatus) {
        await tx.query("update payments set status = $1, updated_at = now() where reference = $2", [newStatus, reference]);
      }

      let eventId: string | undefined = undefined;
      // Emit downstream success event exactly once on transition to SUCCESS
      if (statusChanged && newStatus === "SUCCESS") {
        eventId = await enqueueEvent(tx, "candidate", {
          type: "payment.succeeded",
          aggregateType: "payment",
          aggregateId: reference,
          payload: { reference, candidateId: resolvedCandidateId, amountMinor: resolvedAmountMinor },
        });
      }

      return { reference, status: newStatus, previousStatus: currentStatus, eventId, duplicate: !statusChanged && currentStatus === status };
    });

    res.status(200).json({ received: true, ...result });
  } catch (err: any) {
    ctx.log.error("payment callback error", { err: err?.message });
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});
// Deterministic Exam Allocation Endpoint for Scenario 2
// Implements deterministic candidate ordering/tie-breaking, center capacity limits, preference respect, unallocated handling, and idempotent resume.
ctx.app.post("/allocations/run", async (req, res) => {
  const { candidates, centres } = req.body ?? {};
  if (!Array.isArray(candidates) || !Array.isArray(centres)) {
    res.status(400).json({ error: "candidates and centres arrays required" });
    return;
  }

  try {
    const result = await withTx(ctx.pool, async (tx) => {
      // 1. Sort candidates deterministically: by score descending, then application timestamp ascending, then candidateId ascending
      const sortedCandidates = [...candidates].sort((a: any, b: any) => {
        if ((b.score ?? 0) !== (a.score ?? 0)) return (b.score ?? 0) - (a.score ?? 0);
        const timeA = new Date(a.appliedAt ?? 0).getTime();
        const timeB = new Date(b.appliedAt ?? 0).getTime();
        if (timeA !== timeB) return timeA - timeB;
        return String(a.candidateId).localeCompare(String(b.candidateId));
      });

      const capacityMap = new Map<string, number>();
      for (const c of centres) {
        capacityMap.set(c.centreId, c.capacity ?? 0);
      }

      const assignedResults: Array<{ candidateId: string; centreId: string | null; status: string }> = [];

      for (const cand of sortedCandidates) {
        // Check if already allocated in database (idempotent resume)
        const existingRes = await tx.query("select candidate_id, centre_id, status from allocations where candidate_id = $1", [cand.candidateId]);
        if (existingRes.rows.length > 0) {
          assignedResults.push({
            candidateId: existingRes.rows[0].candidate_id,
            centreId: existingRes.rows[0].centre_id,
            status: existingRes.rows[0].status,
          });
          if (existingRes.rows[0].status === "ALLOCATED" && existingRes.rows[0].centre_id) {
            const cap = capacityMap.get(existingRes.rows[0].centre_id) ?? 0;
            if (cap > 0) capacityMap.set(existingRes.rows[0].centre_id, cap - 1);
          }
          continue;
        }

        let allocatedCentre: string | null = null;
        const preferences = Array.isArray(cand.preferences) ? cand.preferences : [];

        for (const prefId of preferences) {
          const cap = capacityMap.get(prefId) ?? 0;
          if (cap > 0) {
            allocatedCentre = prefId;
            capacityMap.set(prefId, cap - 1);
            break;
          }
        }

        const status = allocatedCentre ? "ALLOCATED" : "UNALLOCATED";

        await tx.query(
          "insert into allocations (candidate_id, centre_id, status) values ($1, $2, $3) on conflict (candidate_id) do update set centre_id = excluded.centre_id, status = excluded.status, updated_at = now()",
          [cand.candidateId, allocatedCentre, status]
        );

        if (status === "ALLOCATED" && allocatedCentre) {
          await enqueueEvent(tx, "candidate", {
            type: "candidate.allocated",
            aggregateType: "allocation",
            aggregateId: cand.candidateId,
            payload: { candidateId: cand.candidateId, centreId: allocatedCentre },
          });
        }

        assignedResults.push({ candidateId: cand.candidateId, centreId: allocatedCentre, status });
      }

      return { total: sortedCandidates.length, allocations: assignedResults };
    });

    res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    ctx.log.error("allocation error", { err: err?.message });
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});


// --- AUTHENTICATION, RBAC, USER & INSTITUTION MANAGEMENT ---
import { hashPassword, verifyPassword, requireRole, type UserRole } from "@parikshahub/shared";
import { randomUUID } from "node:crypto";

async function checkRateLimit(redis: any, key: string, maxAttempts = 5, windowSeconds = 60): Promise<boolean> {
  const current = await redis.incr(key);
  if (current === 1) {
    await redis.expire(key, windowSeconds);
  }
  return current <= maxAttempts;
}

ctx.app.post("/auth/login", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string") {
    res.status(400).json({ error: "email and password required" });
    return;
  }
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const rateLimitKey = `ratelimit:login:${ip}:${email}`;
  const allowed = await checkRateLimit(ctx.redis, rateLimitKey, 5, 60);
  if (!allowed) {
    res.status(429).json({ error: "Too many login attempts. Please try again after 1 minute." });
    return;
  }
  try {
    const userRes = await ctx.pool.query(
      "select user_id, email, password_hash, full_name, role, institution_id, is_active from users where email = $1",
      [email.toLowerCase().trim()]
    );
    if (userRes.rows.length === 0) {
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }
    const u = userRes.rows[0];
    if (!u.is_active) {
      res.status(403).json({ error: "Account is inactive." });
      return;
    }
    if (!verifyPassword(password, u.password_hash)) {
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }
    const token = randomUUID();
    const expiresAt = new Date(Date.now() + 8 * 3600 * 1000);
    await ctx.pool.query(
      "insert into sessions (token, user_id, role, institution_id, expires_at) values ($1, $2, $3, $4, $5)",
      [token, u.user_id, u.role, u.institution_id, expiresAt]
    );
    await ctx.pool.query(
      "insert into audit_logs (user_id, action, details, ip_address) values ($1, $2, $3, $4)",
      [u.user_id, "LOGIN", JSON.stringify({ email: u.email, role: u.role }), ip]
    );
    res.status(200).json({
      success: true,
      token,
      user: { userId: u.user_id, email: u.email, fullName: u.full_name, role: u.role, institutionId: u.institution_id },
      expiresAt: expiresAt.toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});

ctx.app.post("/auth/logout", async (req, res) => {
  const token = (req as any).token || req.header("x-session-token") || (req.header("authorization")?.startsWith("Bearer ") ? req.header("authorization")!.slice(7) : undefined);
  if (token) {
    await ctx.pool.query("delete from sessions where token = $1", [token]).catch(() => undefined);
  }
  res.status(200).json({ success: true, message: "Logged out successfully" });
});

ctx.app.get("/auth/me", async (req, res) => {
  const user = (req as any).user;
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  res.status(200).json({ success: true, user });
});
// Institutions & Users Management
ctx.app.get("/institutions", requireRole(["Super Admin", "Institution Admin", "Exam Officer", "Centre Administrator", "Evaluator"]), async (req, res) => {
  try {
    const r = await ctx.pool.query("select institution_id as \"institutionId\", name, code, created_at as \"createdAt\" from institutions order by name");
    res.status(200).json({ success: true, institutions: r.rows });
  } catch (err: any) {
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});

ctx.app.post("/institutions", requireRole(["Super Admin"]), async (req, res) => {
  const { name, code } = req.body ?? {};
  if (typeof name !== "string" || typeof code !== "string" || !name.trim() || !code.trim()) {
    res.status(400).json({ error: "name and code required" });
    return;
  }
  try {
    const institutionId = `inst-${randomUUID().slice(0, 8)}`;
    await ctx.pool.query(
      "insert into institutions (institution_id, name, code) values ($1, $2, $3)",
      [institutionId, name.trim(), code.trim().toUpperCase()]
    );
    await ctx.pool.query(
      "insert into audit_logs (user_id, action, details) values ($1, $2, $3)",
      [(req as any).user.userId, "CREATE_INSTITUTION", JSON.stringify({ institutionId, name, code })]
    );
    res.status(201).json({ success: true, institutionId, name, code });
  } catch (err: any) {
    res.status(500).json({ error: "internal error or duplicate code", message: err?.message });
  }
});

ctx.app.get("/users", requireRole(["Super Admin", "Institution Admin"]), async (req, res) => {
  const currentUser = (req as any).user;
  try {
    let query = "select user_id as \"userId\", email, full_name as \"fullName\", role, institution_id as \"institutionId\", is_active as \"isActive\", created_at as \"createdAt\" from users";
    let params: any[] = [];
    if (currentUser.role === "Institution Admin") {
      query += " where institution_id = $1";
      params = [currentUser.institutionId];
    }
    query += " order by created_at desc";
    const r = await ctx.pool.query(query, params);
    res.status(200).json({ success: true, users: r.rows });
  } catch (err: any) {
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});


// Foundation scaffolding (removed or kept behind ENABLE_SMOKE): proves state + outbox commit together.
if (env("ENABLE_SMOKE", "false") === "true") {
  ctx.app.post("/internal/smoke/event", async (req, res) => {
    const marker = String(req.body?.marker ?? "none");
    const eventId = await withTx(ctx.pool, (tx) =>
      enqueueEvent(tx, "candidate", { type: "smoke.ping", aggregateType: "smoke", aggregateId: marker, payload: { marker } }));
    res.status(202).json({ eventId });
  });
}
ctx.app.post("/users", requireRole(["Super Admin", "Institution Admin"]), async (req, res) => {
  const currentUser = (req as any).user;
  const { email, password, fullName, role, institutionId, isActive } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string" || typeof fullName !== "string" || typeof role !== "string") {
    res.status(400).json({ error: "email, password, fullName, and role required" });
    return;
  }
  const validRoles: UserRole[] = ["Super Admin", "Institution Admin", "Exam Officer", "Centre Administrator", "Evaluator", "Candidate"];
  if (!validRoles.includes(role as UserRole)) {
    res.status(400).json({ error: "Invalid role specified" });
    return;
  }
  if (currentUser.role !== "Super Admin" && (role === "Super Admin" || role === "Institution Admin")) {
    res.status(403).json({ error: "Institution Admin cannot create admin users" });
    return;
  }
  const targetInstId = currentUser.role === "Super Admin" ? (institutionId ?? currentUser.institutionId) : currentUser.institutionId;
  try {
    const userId = `usr-${randomUUID().slice(0, 8)}`;
    const passwordHash = hashPassword(password);
    const activeStatus = typeof isActive === "boolean" ? isActive : true;
    await ctx.pool.query(
      "insert into users (user_id, email, password_hash, full_name, role, institution_id, is_active) values ($1, $2, $3, $4, $5, $6, $7)",
      [userId, email.toLowerCase().trim(), passwordHash, fullName.trim(), role, targetInstId, activeStatus]
    );
    await ctx.pool.query(
      "insert into audit_logs (user_id, action, details) values ($1, $2, $3)",
      [currentUser.userId, "CREATE_USER", JSON.stringify({ userId, email, role, institutionId: targetInstId })]
    );
    res.status(201).json({ success: true, userId, email, fullName, role, institutionId: targetInstId, isActive: activeStatus });
  } catch (err: any) {
    res.status(500).json({ error: "internal error or email already exists", message: err?.message });
  }
});

ctx.app.put("/users/:userId", requireRole(["Super Admin", "Institution Admin"]), async (req, res) => {
  const currentUser = (req as any).user;
  const { userId } = req.params;
  const { fullName, role, institutionId, isActive, password } = req.body ?? {};
  try {
    const targetRes = await ctx.pool.query("select user_id, role, institution_id from users where user_id = $1", [userId]);
    if (targetRes.rows.length === 0) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    const targetUser = targetRes.rows[0];
    if (currentUser.role !== "Super Admin") {
      if (targetUser.institution_id !== currentUser.institutionId) {
        res.status(403).json({ error: "Cannot modify users outside your institution" });
        return;
      }
      if (targetUser.role === "Super Admin" || targetUser.role === "Institution Admin") {
        res.status(403).json({ error: "Institution Admin cannot modify administrator accounts" });
        return;
      }
      if (role === "Super Admin" || role === "Institution Admin") {
        res.status(403).json({ error: "Cannot elevate user to administrative roles" });
        return;
      }
    }
    if (currentUser.userId === userId && ((role && role !== currentUser.role) || isActive === false)) {
      if (currentUser.role !== "Super Admin") {
        res.status(403).json({ error: "Cannot change your own role or deactivate your own account" });
        return;
      }
    }
    let query = "update users set updated_at = now()";
    let params: any[] = [];
    let idx = 1;
    if (fullName) { query += `, full_name = $${idx++}`; params.push(fullName.trim()); }
    if (role) { query += `, role = $${idx++}`; params.push(role); }
    if (institutionId !== undefined && currentUser.role === "Super Admin") { query += `, institution_id = $${idx++}`; params.push(institutionId); }
    if (isActive !== undefined) { query += `, is_active = $${idx++}`; params.push(Boolean(isActive)); }
    if (password) { query += `, password_hash = $${idx++}`; params.push(hashPassword(password)); }
    query += ` where user_id = $${idx++}`;
    params.push(userId);
    await ctx.pool.query(query, params);
    await ctx.pool.query(
      "insert into audit_logs (user_id, action, details) values ($1, $2, $3)",
      [currentUser.userId, "UPDATE_USER", JSON.stringify({ modifiedUserId: userId, role, isActive })]
    );
    res.status(200).json({ success: true, message: "User updated successfully" });
  } catch (err: any) {
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});

await ctx.start();

