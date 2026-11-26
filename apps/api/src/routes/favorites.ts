import { Router } from 'express';
import { favoriteController } from '../controllers/favoriteController';
import { requireAuth } from '../middleware/auth';
import { noStoreCache } from '../middleware/cacheControl';

const router = Router();

router.use(noStoreCache());
router.use(requireAuth);

router.get('/', favoriteController.getFavorites);
router.post('/', favoriteController.addFavorite);
router.delete('/:variantId', favoriteController.removeFavorite);

export default router;
