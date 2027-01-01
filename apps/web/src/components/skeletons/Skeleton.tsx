import React from 'react';
import { cn } from '@/utils/cn';

interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  className?: string;
}

/**
 * Base shimmer primitive matching Pure-White Editorial Jet Black surfaces
 * (#F5F5F4 base with subtle #EAEAE8 sweep, respecting prefers-reduced-motion).
 */
export function Skeleton({ className, ...props }: SkeletonProps) {
  return (
    <div
      className={cn('skeleton-shimmer rounded-lg', className)}
      aria-hidden="true"
      {...props}
    />
  );
}
