'use client';

import React, { useState } from 'react';
import { X, SlidersHorizontal, ChevronDown, ChevronUp, Store, Check } from 'lucide-react';
import type { Category, Brand } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/utils/cn';
import { CONFIGURED_STORES } from '@pakprice/shared';

interface FilterSidebarProps {
  categories: Category[];
  brands: Brand[];
  selectedCategory: string;
  selectedBrand: string;
  selectedStore?: string;
  minPrice?: number;
  maxPrice?: number;
  inStockOnly?: boolean;
  minStores?: number;
  onCategoryChange: (slug: string) => void;
  onBrandChange: (slug: string) => void;
  onStoreChange: (slug: string) => void;
  onPriceChange: (min?: number, max?: number) => void;
  onInStockChange: (inStock?: boolean) => void;
  onMinStoresChange: (minStores?: number) => void;
  onClearAll: () => void;
  mobileOpen?: boolean;
  onMobileOpenChange?: (open: boolean) => void;
  totalCount?: number;
  hideMobileTrigger?: boolean;
}

const STORES = [
  { slug: '', name: 'All Stores' },
  ...CONFIGURED_STORES.map((s) => ({ slug: s.slug, name: s.name })),
];

/**
 * Pure-White Editorial FilterSidebar — desktop sidebar + mobile sheet.
 */
export default function FilterSidebar({
  categories,
  brands,
  selectedCategory,
  selectedBrand,
  selectedStore = '',
  minPrice,
  maxPrice,
  inStockOnly = false,
  minStores,
  onCategoryChange,
  onBrandChange,
  onStoreChange,
  onPriceChange,
  onInStockChange,
  onMinStoresChange,
  onClearAll,
  mobileOpen: controlledMobileOpen,
  onMobileOpenChange,
  totalCount,
  hideMobileTrigger = false,
}: FilterSidebarProps) {
  const [internalMobileOpen, setInternalMobileOpen] = useState(false);
  const mobileOpen = controlledMobileOpen !== undefined ? controlledMobileOpen : internalMobileOpen;
  const setMobileOpen = onMobileOpenChange ?? setInternalMobileOpen;
  const [categoriesExpanded, setCategoriesExpanded] = useState(true);
  const [brandsExpanded, setBrandsExpanded] = useState(true);
  const [priceExpanded, setPriceExpanded] = useState(true);
  const [storesExpanded, setStoresExpanded] = useState(true);

  const [localMin, setLocalMin] = useState(minPrice ? String(minPrice) : '');
  const [localMax, setLocalMax] = useState(maxPrice ? String(maxPrice) : '');

  const hasFilters = Boolean(
    selectedCategory ||
      selectedBrand ||
      selectedStore ||
      minPrice !== undefined ||
      maxPrice !== undefined ||
      inStockOnly ||
      minStores !== undefined
  );

  const activeFilterCount = [
    selectedCategory,
    selectedBrand,
    selectedStore,
    minPrice !== undefined || maxPrice !== undefined,
    inStockOnly,
    minStores !== undefined,
  ].filter(Boolean).length;

  const handleApplyPrice = (e: React.FormEvent) => {
    e.preventDefault();
    const min = localMin ? parseInt(localMin, 10) : undefined;
    const max = localMax ? parseInt(localMax, 10) : undefined;
    onPriceChange(
      !isNaN(min as number) ? min : undefined,
      !isNaN(max as number) ? max : undefined
    );
  };

  const rootCategories = categories.filter((c) => c.parent_id === null);
  const childCategories = (parentId: string) =>
    categories.filter((c) => c.parent_id === parentId);

  const content = (
    <div className="space-y-5">
      {/* Desktop header row */}
      <div className="hidden lg:flex items-center justify-between">
        <h2 className="font-display text-sm font-bold text-[#111111]">Filters</h2>
        {hasFilters && (
          <button
            type="button"
            onClick={() => {
              setLocalMin('');
              setLocalMax('');
              onClearAll();
            }}
            className="text-xs text-[#57534E] hover:text-[#111111] underline underline-offset-2 font-medium transition-colors"
          >
            Clear all
          </button>
        )}
      </div>

      {/* Availability & Multi-Store Toggles */}
      <div className="space-y-1.5 sm:space-y-2.5">
        <label className="flex items-center gap-2.5 min-h-[40px] sm:min-h-0 py-1 sm:py-0 cursor-pointer text-sm font-medium text-[#111111] select-none">
          <input
            type="checkbox"
            checked={inStockOnly}
            onChange={(e) => onInStockChange(e.target.checked || undefined)}
            className="w-5 h-5 sm:w-4 sm:h-4 rounded border-[#D6D3D1] accent-[#111111] cursor-pointer shrink-0"
          />
          <span>In Stock Only</span>
        </label>

        <label className="flex items-center gap-2.5 min-h-[40px] sm:min-h-0 py-1 sm:py-0 cursor-pointer text-sm font-medium text-[#111111] select-none">
          <input
            type="checkbox"
            checked={minStores === 2}
            onChange={(e) => onMinStoresChange(e.target.checked ? 2 : undefined)}
            className="w-5 h-5 sm:w-4 sm:h-4 rounded border-[#D6D3D1] accent-[#111111] cursor-pointer shrink-0"
          />
          <span className="flex items-center gap-1.5">
            <Store className="w-3.5 h-3.5 text-[#16A34A]" aria-hidden="true" />
            <span>2+ Stores Found</span>
          </span>
        </label>
      </div>

      <div className="border-t border-[#F5F5F4]" />

      {/* Price Range Filter */}
      <div>
        <button
          type="button"
          className="w-full flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#78716C] mb-2.5 hover:text-[#111111] transition-colors"
          onClick={() => setPriceExpanded((v) => !v)}
          aria-expanded={priceExpanded}
        >
          <span>Price Range (Rs.)</span>
          {priceExpanded ? (
            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>

        {priceExpanded && (
          <form onSubmit={handleApplyPrice} className="space-y-2.5 pt-1">
            <div className="flex items-center gap-2">
              <Input
                type="number"
                placeholder="Min"
                value={localMin}
                onChange={(e) => setLocalMin(e.target.value)}
                className="h-11 sm:h-9 text-base sm:text-xs px-3 sm:px-2.5 rounded-xl font-price tabular-nums"
                min="0"
              />
              <span className="text-[#78716C] text-xs">&ndash;</span>
              <Input
                type="number"
                placeholder="Max"
                value={localMax}
                onChange={(e) => setLocalMax(e.target.value)}
                className="h-11 sm:h-9 text-base sm:text-xs px-3 sm:px-2.5 rounded-xl font-price tabular-nums"
                min="0"
              />
            </div>
            <Button
              type="submit"
              size="sm"
              className="w-full h-10 sm:h-8 text-xs rounded-full bg-[#111111] text-white hover:bg-[#27272A]"
            >
              Apply Price
            </Button>
          </form>
        )}
      </div>

      <div className="border-t border-[#F5F5F4]" />

      {/* Stores Filter */}
      <div>
        <button
          type="button"
          className="w-full flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#78716C] mb-2 hover:text-[#111111] transition-colors"
          onClick={() => setStoresExpanded((v) => !v)}
          aria-expanded={storesExpanded}
        >
          <span>Store</span>
          {storesExpanded ? (
            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>

        {storesExpanded && (
          <div className="space-y-1">
            {STORES.map((s) => (
              <FilterOption
                key={s.slug || 'all'}
                label={s.name}
                isActive={selectedStore === s.slug}
                onClick={() => onStoreChange(s.slug)}
              />
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-[#F5F5F4]" />

      {/* Categories */}
      <div>
        <button
          type="button"
          className="w-full flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#78716C] mb-2 hover:text-[#111111] transition-colors"
          onClick={() => setCategoriesExpanded((v) => !v)}
          aria-expanded={categoriesExpanded}
        >
          <span>Category</span>
          {categoriesExpanded ? (
            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>

        {categoriesExpanded && (
          <div className="space-y-1 max-h-64 overflow-y-auto pr-1">
            <FilterOption
              label="All Categories"
              isActive={!selectedCategory}
              onClick={() => onCategoryChange('')}
            />
            {rootCategories.map((root) => {
              const children = childCategories(root.id);
              return (
                <React.Fragment key={root.id}>
                  <FilterOption
                    label={root.name}
                    isActive={selectedCategory === root.slug}
                    onClick={() => onCategoryChange(root.slug)}
                    isParent
                  />
                  {children.map((child) => (
                    <FilterOption
                      key={child.id}
                      label={child.name}
                      isActive={selectedCategory === child.slug}
                      onClick={() => onCategoryChange(child.slug)}
                      indent
                    />
                  ))}
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>

      <div className="border-t border-[#F5F5F4]" />

      {/* Brands */}
      <div>
        <button
          type="button"
          className="w-full flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#78716C] mb-2 hover:text-[#111111] transition-colors"
          onClick={() => setBrandsExpanded((v) => !v)}
          aria-expanded={brandsExpanded}
        >
          <span>Brand</span>
          {brandsExpanded ? (
            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>

        {brandsExpanded && (
          <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
            <FilterOption
              label="All Brands"
              isActive={!selectedBrand}
              onClick={() => onBrandChange('')}
            />
            {brands.map((brand) => (
              <FilterOption
                key={brand.id}
                label={brand.name}
                isActive={selectedBrand === brand.slug}
                onClick={() => onBrandChange(brand.slug)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Mobile toggle button & slide-over drawer */}
      <div className="lg:hidden">
        {!hideMobileTrigger && (
          <div className="mb-4">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setMobileOpen(!mobileOpen)}
              id="filter-toggle-button"
              aria-expanded={mobileOpen}
              className="h-11 px-4 rounded-full border-[#E7E5E4] bg-white text-[#111111] font-medium"
            >
              <SlidersHorizontal className="w-4 h-4 mr-2" aria-hidden="true" />
              Filters
              {hasFilters && (
                <span className="ml-2 w-5 h-5 rounded-full bg-[#111111] text-white text-xs flex items-center justify-center font-bold tabular-nums">
                  {activeFilterCount}
                </span>
              )}
            </Button>
          </div>
        )}

        {/* Mobile slide-over drawer */}
        {mobileOpen && (
          <>
            <div
              className="fixed inset-0 bg-black/30 backdrop-blur-[2px] z-40 animate-fade-in"
              onClick={() => setMobileOpen(false)}
              aria-hidden="true"
            />
            <div
              className="fixed inset-y-0 left-0 w-full max-w-sm bg-white border-r border-[#E7E5E4] z-50 flex flex-col animate-slide-up"
              role="dialog"
              aria-modal="true"
              aria-label="Product discovery filters"
            >
              {/* Sticky Header */}
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#E7E5E4] bg-white shrink-0">
                <div className="flex items-center gap-2.5">
                  <h2 className="font-display text-base font-bold text-[#111111]">
                    Filters
                  </h2>
                  {hasFilters && (
                    <span className="px-2 py-0.5 rounded-full bg-[#111111] text-white text-xs font-bold tabular-nums">
                      {activeFilterCount}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {hasFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setLocalMin('');
                        setLocalMax('');
                        onClearAll();
                      }}
                      className="text-xs text-[#57534E] hover:text-[#111111] underline underline-offset-2 font-medium px-2 py-2"
                    >
                      Clear all
                    </button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setMobileOpen(false)}
                    aria-label="Close filters"
                    className="w-11 h-11 rounded-full"
                  >
                    <X className="w-5 h-5" aria-hidden="true" />
                  </Button>
                </div>
              </div>

              {/* Scrollable Filter Controls */}
              <div className="flex-1 overflow-y-auto px-5 py-5">
                {content}
              </div>

              {/* Sticky Bottom CTA */}
              <div className="px-5 py-4 border-t border-[#E7E5E4] bg-white shrink-0">
                <Button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  className="w-full h-12 rounded-full bg-[#111111] text-white hover:bg-[#27272A] font-semibold text-sm font-price tabular-nums"
                >
                  {totalCount !== undefined
                    ? `Show ${totalCount.toLocaleString()} Results`
                    : 'Show Results'}
                </Button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Desktop sidebar */}
      <aside className="hidden lg:block w-64 shrink-0" aria-label="Product discovery filters">
        <div className="sticky top-24 p-5 rounded-2xl border border-[#E7E5E4] bg-white">
          {content}
        </div>
      </aside>
    </>
  );
}

interface FilterOptionProps {
  label: string;
  isActive: boolean;
  onClick: () => void;
  isParent?: boolean;
  indent?: boolean;
}

function FilterOption({ label, isActive, onClick, isParent, indent }: FilterOptionProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full text-left px-3 py-2.5 sm:py-1.5 min-h-[44px] sm:min-h-0 rounded-lg text-sm transition-colors flex items-center justify-between',
        indent ? 'pl-5 text-xs' : '',
        isParent ? 'font-medium' : 'font-normal',
        isActive
          ? 'bg-[#111111] text-white font-medium'
          : 'text-[#57534E] hover:text-[#111111] hover:bg-[#F5F5F4]'
      )}
      aria-pressed={isActive}
    >
      <span className="line-clamp-1">{label}</span>
      {isActive && <Check className="w-3.5 h-3.5 text-white flex-shrink-0 ml-1" />}
    </button>
  );
}
