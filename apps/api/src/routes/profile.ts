import { Router } from 'express';
import { profileController } from '../controllers/profileController';
import { requireAuth } from '../middleware/auth';
import { noStoreCache } from '../middleware/cacheControl';

const router = Router();

router.use(noStoreCache());
router.use(requireAuth);

router.get('/', profileController.getProfile);
router.patch('/', profileController.updateProfile);

export default router;
