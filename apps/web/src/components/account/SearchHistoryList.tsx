'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import apiClient from '@/lib/axios';
import { Loader2, Trash2, Search, History } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function SearchHistoryList() {
  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchHistory();
  }, []);

  const fetchHistory = async () => {
    setLoading(true);
    try {
      const res = await apiClient.get('/api/v1/search-history');
      setHistory(res.data.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const removeHistoryItem = async (id: string) => {
    try {
      await apiClient.delete(`/api/v1/search-history/${id}`);
      setHistory(history.filter(h => h.id !== id));
    } catch (err) {
      console.error(err);
    }
  };

  const clearAllHistory = async () => {
    try {
      await apiClient.delete('/api/v1/search-history');
      setHistory([]);
    } catch (err) {
      console.error(err);
    }
  };

  if (loading) return <div className="flex justify-center p-8"><Loader2 className="w-6 h-6 animate-spin text-[#111111]" /></div>;

  if (history.length === 0) {
    return (
      <div className="bg-white border border-[#E7E5E4] rounded-2xl p-12 flex flex-col items-center justify-center text-center">
        <History className="w-11 h-11 text-[#78716C] mb-4" />
        <h2 className="font-display text-xl font-bold text-[#111111] mb-2">No search history</h2>
        <p className="text-sm text-[#57534E] mb-6">
          Your recent searches will appear here.
        </p>
        <Button asChild className="rounded-full px-6">
          <Link href="/search">Start Searching</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="bg-white border border-[#E7E5E4] rounded-2xl p-6">
      <div className="flex items-center justify-between mb-6">
        <h2 className="font-display text-xl font-bold text-[#111111]">Search History</h2>
        <Button variant="ghost" size="sm" onClick={clearAllHistory} className="text-[#57534E] hover:text-rose-600 rounded-full">
          Clear All
        </Button>
      </div>

      <div className="divide-y divide-[#E7E5E4]">
        {history.map((item) => (
          <div key={item.id} className="py-3 flex items-center justify-between gap-4 group">
            <Link 
              href={`/search?q=${encodeURIComponent(item.query)}`}
              className="flex items-center gap-3 flex-1 min-w-0"
            >
              <Search className="w-4 h-4 text-[#78716C] shrink-0" />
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
                  {item.result_count !== null && (
                    <>
                      <span>&middot;</span>
                      <span>{item.result_count} result{item.result_count !== 1 ? 's' : ''}</span>
                    </>
                  )}
                </div>
              </div>
            </Link>

            <Button
              variant="ghost"
              size="icon"
              className="opacity-0 group-hover:opacity-100 text-[#78716C] hover:text-rose-600 hover:bg-rose-50 transition-all shrink-0 rounded-full"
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
