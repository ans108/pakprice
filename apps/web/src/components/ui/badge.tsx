import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/utils/cn';

const badgeVariants = cva(
  'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-[#111111] text-white',
        secondary: 'border-[#E7E5E4] bg-[#F5F5F4] text-[#57534E]',
        destructive: 'border-transparent bg-destructive text-destructive-foreground',
        outline: 'border-[#E7E5E4] bg-white text-[#111111]',
        success: 'border-[#16A34A]/20 bg-[#F0FDF4] text-[#16A34A]',
        warning: 'border-[#D97706]/25 bg-[#FEF3C7] text-[#D97706]',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
