import { Request, Response, NextFunction } from 'express';
import { supabase } from '../database/supabase';
import { ProfileRepository } from '../repositories/profileRepository';
import { AppError } from '../middleware/errorHandler';

const profileRepo = new ProfileRepository(supabase!);

export const profileController = {
  getProfile: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user!.id;
      const profile = await profileRepo.findByUserId(userId);

      if (!profile) {
        throw { statusCode: 404, message: 'Profile not found' } as AppError;
      }

      res.json({ success: true, data: profile });
    } catch (err) {
      next(err);
    }
  },

  updateProfile: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user!.id;
      const { display_name, avatar_url } = req.body ?? {};
      const updates: { display_name?: string; avatar_url?: string } = {};

      if (display_name !== undefined) {
        if (typeof display_name !== 'string') {
          throw { statusCode: 400, message: 'display_name must be a string' } as AppError;
        }
        const trimmedName = display_name.trim();
        if (trimmedName.length > 100) {
          throw { statusCode: 400, message: 'display_name must be 100 characters or fewer' } as AppError;
        }
        updates.display_name = trimmedName;
      }

      if (avatar_url !== undefined) {
        if (avatar_url === null || avatar_url === '') {
          updates.avatar_url = '';
        } else if (typeof avatar_url === 'string') {
          const trimmedUrl = avatar_url.trim();
          if (trimmedUrl.length > 500) {
            throw { statusCode: 400, message: 'avatar_url must be 500 characters or fewer' } as AppError;
          }
          let parsed: URL;
          try {
            parsed = new URL(trimmedUrl);
          } catch {
            throw { statusCode: 400, message: 'avatar_url must be a valid https URL' } as AppError;
          }
          if (parsed.protocol !== 'https:') {
            throw { statusCode: 400, message: 'avatar_url must use https://' } as AppError;
          }
          updates.avatar_url = parsed.toString();
        } else {
          throw { statusCode: 400, message: 'avatar_url must be a string' } as AppError;
        }
      }

      const profile = await profileRepo.updateProfile(userId, updates);

      if (!profile) {
        throw { statusCode: 404, message: 'Profile not found' } as AppError;
      }

      res.json({ success: true, data: profile });
    } catch (err) {
      next(err);
    }
  }
};
