'use client';

import React from 'react';
import Link, { type LinkProps } from 'next/link';
import { clearHomeSearchState } from '@/lib/recentActivity';

type ClearHomeSearchLinkProps = LinkProps &
  React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    children: React.ReactNode;
  };

export default function ClearHomeSearchLink({
  onClick,
  children,
  ...props
}: ClearHomeSearchLinkProps) {
  return (
    <Link
      {...props}
      onClick={(e) => {
        clearHomeSearchState();
        onClick?.(e);
      }}
    >
      {children}
    </Link>
  );
}
