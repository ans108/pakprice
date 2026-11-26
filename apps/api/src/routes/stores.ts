import { Router } from 'express';
import { storesController } from '../controllers/storesController';
import { publicEdgeCache } from '../middleware/cacheControl';

const router = Router();

router.get('/', publicEdgeCache(1800, 3600), storesController.list);

export default router;
