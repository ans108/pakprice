/**
 * Re-export shared discontinued / 404 / 410 offer purge helper from `@pakprice/shared`
 * so scraper services and CLI scripts use the single canonical purge implementation.
 */
export {
  purgeDiscontinuedOffer,
  type DiscontinuedPurgeReason,
  type PurgeDiscontinuedOfferInput,
  type PurgeDiscontinuedOfferResult,
  type PurgeSupabaseClientLike,
} from '@pakprice/shared';
