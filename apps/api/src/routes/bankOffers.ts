import { Router } from 'express';
import { bankOfferController } from '../controllers/bankOfferController';
import { publicEdgeCache } from '../middleware/cacheControl';
import { cacheResponse } from '../middleware/cache';

const router = Router();

// Bank offers are public
router.get('/', publicEdgeCache(900, 1800), cacheResponse({ ttlSeconds: 900, keyPrefix: 'bank-offers' }), bankOfferController.getOffers);

export default router;
