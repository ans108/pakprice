'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import apiClient from '@/lib/axios';
import { Loader2, Trash2, Search, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface SearchHistoryListProps {
  onCountChange?: (count: number) => void;
}

export function SearchHistoryList({ onCountChange }: SearchHistoryListProps) {
  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void fetchHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncHistory = (next: any[]) => {
    setHistory(next);
    onCountChange?.(next.length);
  };

  const fetchHistory = async () => {
    setLoading(true);
    try {
      const res = await apiClient.get('/api/v1/search-history');
      syncHistory(res.data.data ?? []);
    } catch {
      syncHistory([]);
    } finally {
      setLoading(false);
    }
  };

  const removeHistoryItem = async (id: string) => {
    try {
      await apiClient.delete(`/api/v1/search-history/${id}`);
      syncHistory(history.filter((h) => h.id !== id));
    } catch (err) {
      console.error(err);
    }
  };

  const clearAllHistory = async () => {
    try {
      await apiClient.delete('/api/v1/search-history');
      syncHistory([]);
    } catch (err) {
      console.error(err);
    }
  };

  if (loading) {
    return (
      <div className="bg-white border border-[#E7E5E4] rounded-2xl p-12 flex justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-[#111111]" />
      </div>
    );
  }

  if (history.length === 0) {
    return (
      <div className="bg-white border border-[#E7E5E4] rounded-2xl px-6 py-14 flex flex-col items-center justify-center text-center">
        <div className="w-14 h-14 rounded-2xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center mb-4">
          <Clock className="w-6 h-6 text-[#57534E]" aria-hidden="true" />
        </div>
        <h2 className="font-display text-lg font-bold text-[#111111]">No search history yet</h2>
        <p className="text-sm text-[#57534E] mt-1.5 mb-6 max-w-sm">
          Queries you run while signed in appear here for one-tap re-checks.
        </p>
        <Button
          asChild
          className="h-10 px-6 rounded-full bg-[#111111] text-white hover:bg-[#27272A] text-sm font-semibold"
        >
          <Link href="/search">Explore Products</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="bg-white border border-[#E7E5E4] rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b border-[#F5F5F4] flex items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-bold text-[#111111]">Search History</h2>
          <p className="text-xs text-[#78716C] mt-0.5">
            Jump straight back into your recent product comparisons.
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={clearAllHistory}
          className="text-xs text-[#57534E] hover:text-[#DC2626] hover:bg-[#FEF2F2] rounded-full shrink-0"
        >
          Clear All
        </Button>
      </div>

      <div className="divide-y divide-[#F5F5F4]">
        {history.map((item) => (
          <div
            key={item.id}
            className="px-6 py-3.5 flex items-center justify-between gap-4 group hover:bg-[#FAFAFA] transition-colors"
          >
            <Link
              href={`/search?q=${encodeURIComponent(item.query)}`}
              className="flex items-center gap-3 flex-1 min-w-0"
            >
              <div className="w-8 h-8 rounded-lg bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center shrink-0">
                <Search className="w-3.5 h-3.5 text-[#57534E]" aria-hidden="true" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-[#111111] truncate group-hover:underline">
                  {item.query}
                </p>
                <div className="flex items-center gap-2 text-[11px] text-[#78716C] mt-0.5 font-price tabular-nums">
                  <span>
                    {new Date(item.created_at).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                      timeZone: 'Asia/Karachi',
                    })}
                  </span>
                  {item.result_count !== null && item.result_count !== undefined && (
                    <>
                      <span>&middot;</span>
                      <span>
                        {item.result_count} result{item.result_count !== 1 ? 's' : ''}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </Link>

            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 sm:opacity-0 sm:group-hover:opacity-100 text-[#78716C] hover:text-[#DC2626] hover:bg-[#FEF2F2] transition-all shrink-0 rounded-full"
              onClick={() => removeHistoryItem(item.id)}
              aria-label="Remove search history"
            >
              <Trash2 className="w-4 h-4" />
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
