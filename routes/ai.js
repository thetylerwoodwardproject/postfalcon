import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../utils/asyncHandler.js';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';
import { aiAssistLimiter } from '../middleware/rateLimit.js';
import { saveInstanceSetting } from '../lib/instanceSettings.js';
import { logProductEvent } from '../lib/activityLog.js';
import { AI_MODES, AiError, aiEnabled, assist, readVoice } from '../lib/ai.js';

// The composer's AI assistant (lib/ai.js). Session or Bearer like the rest of /api. Writing
// needs editor (it spends the server's credit); the voice profile is read by everyone and
// changed by managers.
const router = Router();

const assistSchema = z.object({
  mode: z.enum(AI_MODES),
  text: z.string().max(5000).default(''),
  instruction: z.string().trim().max(500).default(''),
  humanize: z.boolean().default(true),
  account_ids: z.array(z.coerce.number().int().positive()).max(20).default([]),
  // The tightest character limit among the picked channels, when the author wants the result to fit.
  limit: z.number().int().min(1).max(5000).nullable().default(null),
}).refine((v) => (v.mode === 'write' ? v.text.trim() || v.instruction : v.text.trim()), { message: 'nothing to work on' });

const voiceSchema = z.object({
  voice: z.object({
    brand: z.string().trim().max(600).default(''),
    tone: z.string().trim().max(600).default(''),
    style: z.string().trim().max(600).default(''),
    avoid: z.string().trim().max(600).default(''),
    examples: z.string().trim().max(1500).default(''),
  }),
  // Keyed by social account id.
  notes: z.record(z.string().regex(/^\d+$/), z.string().trim().max(400)).default({}),
});

router.post(
  '/assist',
  requireRole('editor'),
  aiAssistLimiter,
  validate(assistSchema),
  asyncHandler(async (req, res) => {
    const b = req.body;
    try {
      const out = await assist({ mode: b.mode, text: b.text, instruction: b.instruction, humanize: b.humanize, accountIds: b.account_ids, limit: b.limit });
      await logProductEvent(req.user.id, 'ai_assist', { mode: b.mode, humanize: b.humanize }).catch((err) => req.log.error({ err }, 'failed to record product event'));
      res.json({ text: out.text });
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
      res.status(err.status).json({ error: err.code, message: err.message });
    }
  })
);

router.get(
  '/voice',
  asyncHandler(async (req, res) => {
    res.json({ ...(await readVoice()), enabled: await aiEnabled() });
  })
);

router.put(
  '/voice',
  requireRole('manager'),
  validate(voiceSchema),
  asyncHandler(async (req, res) => {
    const notes = Object.fromEntries(Object.entries(req.body.notes).filter(([, v]) => v));
    await saveInstanceSetting('brand_voice', req.body.voice, req.user.id);
    await saveInstanceSetting('ai_channel_notes', notes, req.user.id);
    res.json({ ...(await readVoice()), enabled: await aiEnabled() });
  })
);

export default router;
