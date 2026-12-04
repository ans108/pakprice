import { cn } from '@/utils/cn';

interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className }: SkeletonProps) {
  return (
    <div
      className={cn('animate-pulse rounded-lg bg-[#F5F5F4]', className)}
      aria-hidden="true"
    />
  );
}

/** Skeleton that matches the Pure-White Editorial ProductCard layout */
export function ProductCardSkeleton() {
  return (
    <div className="flex flex-col rounded-xl sm:rounded-2xl border border-[#E7E5E4] bg-white p-2.5 sm:p-3.5">
      <Skeleton className="w-full aspect-square sm:aspect-[4/3] rounded-xl sm:rounded-2xl" />
      <div className="pt-2.5 sm:pt-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <Skeleton className="h-3 w-14 sm:w-16" />
          <Skeleton className="h-5 w-14 sm:w-16 rounded-full" />
        </div>
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
        <div className="pt-2 flex items-center justify-between gap-2">
          <Skeleton className="h-5 sm:h-6 w-20 sm:w-24" />
          <Skeleton className="h-5 w-16 sm:w-20 rounded-full" />
        </div>
      </div>
    </div>
  );
}
