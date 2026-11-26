import { Router } from 'express';
import { categoriesController } from '../controllers/categoriesController';
import { publicEdgeCache } from '../middleware/cacheControl';

const router = Router();

// GET /api/v1/categories
router.get('/', publicEdgeCache(1800, 3600), categoriesController.list);

export default router;
