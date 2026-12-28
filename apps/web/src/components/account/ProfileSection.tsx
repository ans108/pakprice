'use client';

import React, { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import apiClient from '@/lib/axios';
import { Button } from '@/components/ui/button';
import { Loader2, Check } from 'lucide-react';

export function ProfileSection() {
  const { user } = useAuth();
  const [profile, setProfile] = useState<any>(null);
  const [displayName, setDisplayName] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    let mounted = true;
    apiClient.get('/api/v1/profile')
      .then(res => {
        if (mounted) {
          setProfile(res.data.data);
          setDisplayName(res.data.data.display_name || '');
          setLoading(false);
        }
      })
      .catch(() => {
        if (mounted) setLoading(false);
      });
    return () => { mounted = false; };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSuccess(false);

    try {
      const trimmedName = displayName.trim();
      const res = await apiClient.patch('/api/v1/profile', { display_name: trimmedName });
      setProfile(res.data.data);
      if (trimmedName) {
        await supabase.auth.updateUser({
          data: { full_name: trimmedName, name: trimmedName, display_name: trimmedName },
        });
      }
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
    } catch (err) {
      console.error(err);
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="flex justify-center p-8"><Loader2 className="w-6 h-6 animate-spin text-[#111111]" /></div>;

  return (
    <div className="bg-white border border-[#E7E5E4] rounded-2xl p-6">
      <h2 className="font-display text-xl font-bold text-[#111111] mb-6">Profile Details</h2>

      <form onSubmit={handleSave} className="space-y-4 max-w-md">
        <div>
          <label className="block text-sm font-medium text-[#111111] mb-1.5">Email</label>
          <input
            type="email"
            disabled
            value={user?.email || ''}
            className="w-full px-3.5 py-2.5 bg-[#F5F5F4] border border-[#E7E5E4] rounded-xl text-sm text-[#78716C] cursor-not-allowed"
          />
          <p className="text-xs text-[#78716C] mt-1">Email cannot be changed.</p>
        </div>

        <div>
          <label className="block text-sm font-medium text-[#111111] mb-1.5">Display Name</label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full px-3.5 py-2.5 bg-white border border-[#E7E5E4] rounded-xl text-sm text-[#111111] focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10 transition-all"
            placeholder="Ali Ahmed"
          />
        </div>

        <div className="pt-2 flex items-center gap-4">
          <Button type="submit" disabled={saving} className="rounded-full px-6">
            {saving ? 'Saving...' : 'Save Changes'}
          </Button>
          {success && <span className="text-sm text-[#16A34A] font-medium flex items-center gap-1"><Check className="w-4 h-4" /> Saved</span>}
        </div>
      </form>
    </div>
  );
}
