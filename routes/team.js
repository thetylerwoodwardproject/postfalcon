import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { validate } from '../middleware/validate.js';
import { ROLES, MEMBER_ROLES, roleOf, hasRole } from '../lib/roles.js';
import { createInvite, inviteUrl, listInvites, revokeInvite } from '../lib/signups.js';
import { logProductEvent } from '../lib/activityLog.js';

// The Team page (/team): who's on the team and what each person may do (lib/roles.js), plus the
// invite links that bring new people in. Open to managers and admins, from a browser session
// only (mounted in app.js behind sessionOnly + requireRole('manager')).
//   A manager can invite viewers and editors, and switch people between viewer and editor.
//   An admin can give any role, admin included, to anyone but themselves, so one admin
//   always remains (the same rule as Admin -> Members's admin switch).
// Suspending, deleting and the sign-up mode stay in Admin -> Members.
const router = Router();

const roleSchema = z.object({ role: z.enum(ROLES) });
const inviteSchema = z.object({
  note: z.string().trim().max(200).optional(),
  role: z.enum(MEMBER_ROLES).default('editor'),
});

// The roles this person may hand out.
function grantable(user) {
  return hasRole(user, 'admin') ? ROLES : ['viewer', 'editor'];
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const [{ rows }, invites] = await Promise.all([
      pool.query(
        `SELECT id, email, is_admin, role, created_at, suspended_at IS NOT NULL AS suspended
         FROM users ORDER BY is_admin DESC, created_at, id`
      ),
      listInvites(),
    ]);
    const mine = grantable(req.user);
    res.json({
      me: { id: Number(req.user.id), role: roleOf(req.user), grantable: mine },
      members: rows.map((u) => {
        const role = roleOf(u);
        return {
          id: Number(u.id),
          email: u.email,
          role,
          createdAt: u.created_at,
          suspended: u.suspended,
          // Whether the viewer of this page may change this person's role.
          editable: Number(u.id) !== Number(req.user.id) && mine.includes(role),
        };
      }),
      invites,
    });
  })
);

router.patch(
  '/members/:id',
  validate(roleSchema),
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
    if (id === Number(req.user.id)) {
      return res.status(409).json({ error: 'own_role', message: "You can't change your own role. Ask an admin." });
    }
    const { rows } = await pool.query('SELECT id, email, is_admin, role FROM users WHERE id = $1', [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'not found' });
    const mine = grantable(req.user);
    const { role } = req.body;
    if (!mine.includes(roleOf(rows[0])) || !mine.includes(role)) {
      return res.status(403).json({
        error: 'forbidden',
        message: 'Only an admin can hand out that role or change it for a manager or admin.',
      });
    }
    const { rows: updated } =
      role === 'admin'
        ? await pool.query('UPDATE users SET is_admin = true WHERE id = $1 RETURNING id, email, is_admin, role', [id])
        : await pool.query('UPDATE users SET is_admin = false, role = $2 WHERE id = $1 RETURNING id, email, is_admin, role', [
            id,
            role,
          ]);
    await logProductEvent(id, 'team_role_changed', { role, by: req.user.id }).catch((err) =>
      req.log.error({ err }, 'failed to record product event')
    );
    res.json({ id, email: updated[0].email, role: roleOf(updated[0]) });
  })
);

router.post(
  '/invites',
  validate(inviteSchema),
  asyncHandler(async (req, res) => {
    const { role, note } = req.body;
    if (!grantable(req.user).includes(role)) {
      return res.status(403).json({ error: 'forbidden', message: 'Only an admin can invite a manager.' });
    }
    const { invite, token } = await createInvite({ note: note || null, role, userId: req.user.id });
    res.status(201).json({ ...invite, url: inviteUrl(token) });
  })
);

router.delete(
  '/invites/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
    if (!(await revokeInvite(id))) return res.status(404).json({ error: 'not found' });
    res.status(204).end();
  })
);

export default router;
