import { Skeleton, ProductGridSkeleton } from '@/components/skeletons';

export default function Loading() {
  return (
    <div className="container-section py-8 sm:py-12 space-y-8">
      <div className="space-y-3 max-w-xl">
        <Skeleton className="h-6 w-32 rounded-full" />
        <Skeleton className="h-9 sm:h-11 w-72 sm:w-96 rounded-xl" />
        <Skeleton className="h-4 w-full max-w-md rounded" />
      </div>
      <ProductGridSkeleton count={8} variant="home" />
    </div>
  );
}
