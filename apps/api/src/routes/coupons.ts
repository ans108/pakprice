import { Router } from 'express';
import { couponController } from '../controllers/couponController';
import { publicEdgeCache } from '../middleware/cacheControl';

const router = Router();

// Coupons are public
router.get('/', publicEdgeCache(900, 1800), couponController.getCoupons);

export default router;
