import { Router } from 'express';
import { contactController } from '../controllers/contactController';
import { contactRateLimitMiddleware } from '../middleware/rateLimit';
import { noStoreCache } from '../middleware/cacheControl';

const router = Router();

// POST /api/v1/contact (public inquiry form, strict 5 req / 15 min IP rate limit)
router.post('/', noStoreCache(), contactRateLimitMiddleware, contactController.submit);

export default router;
