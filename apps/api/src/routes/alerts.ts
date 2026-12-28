import { Router } from 'express';
import { alertController } from '../controllers/alertController';
import { requireAuth } from '../middleware/auth';
import { noStoreCache } from '../middleware/cacheControl';
import { alertCreateRateLimitMiddleware } from '../middleware/rateLimit';

const router = Router();

router.use(noStoreCache());

// Public routes (optionalAuth is already applied globally in routes/index.ts)
router.post('/', alertCreateRateLimitMiddleware, alertController.createAlert);
router.get('/unsubscribe', alertController.unsubscribeAlert);

// Authenticated user routes
router.get('/', requireAuth, alertController.getAlerts);
router.get('/my', requireAuth, alertController.getAlerts);
router.patch('/:id', requireAuth, alertController.updateAlert);
router.delete('/:id', requireAuth, alertController.deleteAlert);

export default router;
