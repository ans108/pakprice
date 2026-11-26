import { Router } from 'express';
import { bankOfferController } from '../controllers/bankOfferController';
import { publicEdgeCache } from '../middleware/cacheControl';

const router = Router();

// Bank offers are public
router.get('/', publicEdgeCache(900, 1800), bankOfferController.getOffers);

export default router;
