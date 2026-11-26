import { Router } from 'express';
import { brandsController } from '../controllers/brandsController';
import { publicEdgeCache } from '../middleware/cacheControl';

const router = Router();

// GET /api/v1/brands
router.get('/', publicEdgeCache(1800, 3600), brandsController.list);

export default router;
