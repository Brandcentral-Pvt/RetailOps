import React from 'react';
import { Button, Drawer, Input, Select, Tag } from 'antd';
import { SlidersHorizontal } from 'lucide-react';

const FILTER_SECTION_KEYS = {
  identity: ['sku', 'parentAsin', 'brand', 'category', 'subBsrCategory', 'manufacturer'],
  freshness: ['scrapeStatus', 'availabilityStatus', 'bsrTrend', 'ratingTrend', 'historyDays', 'minBSR', 'maxBSR', 'minRating', 'maxRating'],
  commercial: ['buyBoxWin', 'hasDeal', 'ads', 'dealAccessType', 'priceDispute', 'minPrice', 'maxPrice', 'minReviewCount', 'maxReviewCount'],
  content: ['hasAplus', 'hasVideo', 'minImagesCount', 'maxImagesCount', 'minBulletPoints', 'maxBulletPoints'],
  tagsAge: ['selectedTags', 'ageFilter', 'minReleaseDate', 'maxReleaseDate']
};

const FIELD_LABEL_STYLE = {
  fontSize: 'var(--font-size-xs)',
  fontWeight: 600,
  color: '#52525b',
  marginBottom: 4
};

const CONTROL_STYLE = {
  width: '100%',
  borderRadius: 'var(--radius-md)'
};

function countActiveFilterValues(values, keys) {
  return keys.reduce((count, key) => {
    const value = values?.[key];
    const active = Array.isArray(value) ? value.length > 0 : value !== '' && value != null;
    return count + (active ? 1 : 0);
  }, 0);
}

function FilterLabel({ children }) {
  return <div style={FIELD_LABEL_STYLE}>{children}</div>;
}

function SelectField({ label, value, onChange, options, placeholder = 'All', showSearch = false }) {
  return (
    <div>
      <FilterLabel>{label}</FilterLabel>
      <Select
        size="small"
        placeholder={placeholder}
        value={value || undefined}
        onChange={(nextValue) => onChange(nextValue || '')}
        allowClear
        showSearch={showSearch}
        optionFilterProp="label"
        style={CONTROL_STYLE}
        options={options}
      />
    </div>
  );
}

function RangeField({ label, minKey, maxKey, filters, updateFilter, step }) {
  return (
    <div>
      <FilterLabel>{label}</FilterLabel>
      <div style={{ display: 'flex', gap: 8 }}>
        <Input
          size="small"
          type="number"
          step={step}
          placeholder="Min"
          value={filters?.[minKey] || ''}
          onChange={(event) => updateFilter(minKey, event.target.value)}
          aria-label={`${label} minimum`}
          style={{ ...CONTROL_STYLE, flex: 1 }}
        />
        <Input
          size="small"
          type="number"
          step={step}
          placeholder="Max"
          value={filters?.[maxKey] || ''}
          onChange={(event) => updateFilter(maxKey, event.target.value)}
          aria-label={`${label} maximum`}
          style={{ ...CONTROL_STYLE, flex: 1 }}
        />
      </div>
    </div>
  );
}

function FilterSection({ title, count, children }) {
  return (
    <details className="asin-filter-section" open>
      <summary className="asin-filter-section__summary">
        <span>{title}</span>
        <span className="asin-filter-section__count">{count} active</span>
      </summary>
      {children}
    </details>
  );
}

function ToggleTag({ active, children, onClick }) {
  return (
    <Tag
      className="asin-filter-toggle"
      style={{
        cursor: 'pointer',
        borderRadius: 100,
        fontSize: 10,
        fontWeight: 600,
        padding: '2px 10px',
        margin: 0,
        border: active ? '1px solid var(--text-primary)' : '1px solid var(--border-light)',
        background: active ? 'var(--text-primary)' : 'var(--bg-active)',
        color: active ? '#fff' : '#52525b'
      }}
      role="button"
      tabIndex={0}
      aria-pressed={active}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick();
        }
      }}
      onClick={onClick}
    >
      {children}
    </Tag>
  );
}

export default function AsinFilterDrawer({
  isOpen,
  onClose,
  resetFilters,
  appliedFilterCount,
  filterOptionsLoading,
  filterOptionsError,
  loadFilterOptions,
  filters,
  setFilters,
  filterOptions,
  tagSearch,
  setTagSearch,
  handleApplyFilters
}) {
  const updateFilter = (key, value) => {
    setFilters((previous) => ({ ...previous, [key]: value }));
  };

  const selectedTags = filters?.selectedTags || [];
  const options = filterOptions || {};

  return (
    <Drawer
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: 0 }}>
          <div style={{ background: 'var(--bg-active)', padding: 7, borderRadius: 'var(--radius-md)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <SlidersHorizontal size={16} style={{ color: '#3f3f46' }} aria-hidden="true" />
          </div>
          <span style={{ fontSize: 'var(--font-size-base)', fontWeight: 600, color: 'var(--text-primary)' }}>Filters</span>
        </div>
      }
      placement="right"
      onClose={onClose}
      open={isOpen}
      width="min(400px, 100vw)"
      styles={{
        header: { borderBottom: '1px solid var(--bg-active)', padding: '12px 20px' },
        body: { padding: 0, display: 'flex', flexDirection: 'column', background: '#fff' }
      }}
    >
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '16px 20px' }}>
        <div className="asin-filter-drawer__status" role={filterOptionsError ? 'alert' : 'status'} aria-live="polite">
          <span>
            {filterOptionsLoading
              ? 'Refreshing available filter options…'
              : filterOptionsError
                ? 'Some filter options could not be loaded.'
                : `${appliedFilterCount} applied filter${appliedFilterCount === 1 ? '' : 's'} · changes stay staged until you select Apply filters`}
          </span>
          {filterOptionsError && (
            <button type="button" onClick={loadFilterOptions}>Retry</button>
          )}
        </div>

        <FilterSection
          title="Identity"
          count={countActiveFilterValues(filters, FILTER_SECTION_KEYS.identity)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <FilterLabel>SKU</FilterLabel>
              <Input size="small" placeholder="Enter SKU..." value={filters?.sku || ''} onChange={(event) => updateFilter('sku', event.target.value)} allowClear style={CONTROL_STYLE} />
            </div>
            <div>
              <FilterLabel>Parent ASIN</FilterLabel>
              <Input size="small" placeholder="Enter Parent ASIN..." value={filters?.parentAsin || ''} onChange={(event) => updateFilter('parentAsin', event.target.value)} allowClear style={CONTROL_STYLE} />
            </div>
            <SelectField label="Brand" value={filters?.brand} onChange={(value) => updateFilter('brand', value)} showSearch placeholder="All Brands" options={(options.brands || []).map((brand) => ({ value: brand, label: brand }))} />
            <SelectField label="Category" value={filters?.category} onChange={(value) => updateFilter('category', value)} showSearch placeholder="All Categories" options={(options.categories || []).map((category) => ({ value: category, label: category }))} />
            <SelectField label="Sub BSR Category" value={filters?.subBsrCategory} onChange={(value) => updateFilter('subBsrCategory', value)} showSearch placeholder="All Sub BSR Categories" options={(options.subBsrCategories || []).map((category) => ({ value: category, label: category }))} />
            <div>
              <FilterLabel>Manufacturer</FilterLabel>
              <Input size="small" placeholder="Search manufacturer..." value={filters?.manufacturer || ''} onChange={(event) => updateFilter('manufacturer', event.target.value)} allowClear style={CONTROL_STYLE} />
            </div>
          </div>
        </FilterSection>

        <div className="asin-filter-section__divider" />

        <FilterSection
          title="Issues/Freshness"
          count={countActiveFilterValues(filters, FILTER_SECTION_KEYS.freshness)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <SelectField label="Scrape Status" value={filters?.scrapeStatus} onChange={(value) => updateFilter('scrapeStatus', value)} showSearch placeholder="All Statuses" options={(options.scrapeStatuses || []).map((status) => ({ value: status, label: status }))} />
            <SelectField
              label="Availability"
              value={filters?.availabilityStatus}
              onChange={(value) => updateFilter('availabilityStatus', value)}
              options={[
                { value: 'In Stock', label: 'In Stock' },
                { value: 'Out of Stock', label: 'Out of Stock' },
                { value: 'ADD TO BAG', label: 'Add to Bag' },
                { value: 'ADD TO CART', label: 'Add to Cart' },
                { value: 'OUT OF STOCK', label: 'Out of Stock label' },
                { value: 'SOLD OUT', label: 'Sold Out' },
                { value: 'NOTIFY ME', label: 'Notify Me' },
                { value: 'Available', label: 'Available' },
                { value: 'Currently unavailable.', label: 'Unavailable' }
              ]}
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <SelectField
                label="BSR Trend"
                value={filters?.bsrTrend}
                onChange={(value) => updateFilter('bsrTrend', value)}
                options={[{ value: 'Grow', label: 'Growing' }, { value: 'Down', label: 'Down' }, { value: 'Stable', label: 'Stable' }]}
                placeholder="All Trends"
              />
              <SelectField
                label="Rating Trend"
                value={filters?.ratingTrend}
                onChange={(value) => updateFilter('ratingTrend', value)}
                options={[{ value: 'Grow', label: 'Growing' }, { value: 'Down', label: 'Down' }, { value: 'Stable', label: 'Stable' }]}
                placeholder="All Trends"
              />
            </div>
            <SelectField
              label="History Data Range"
              value={filters?.historyDays}
              onChange={(value) => updateFilter('historyDays', value)}
              placeholder="Default: 14 Days"
              options={[{ value: '1', label: 'Today Only' }, { value: '7', label: 'Last 7 Days' }, { value: '14', label: 'Last 14 Days' }, { value: '30', label: 'Last 30 Days' }, { value: '90', label: 'Last 90 Days' }]}
            />
            <RangeField label="BSR Range" minKey="minBSR" maxKey="maxBSR" filters={filters} updateFilter={updateFilter} />
            <RangeField label="Rating Range" minKey="minRating" maxKey="maxRating" filters={filters} updateFilter={updateFilter} step="0.1" />
          </div>
        </FilterSection>

        <div className="asin-filter-section__divider" />

        <FilterSection
          title="Commercial"
          count={countActiveFilterValues(filters, FILTER_SECTION_KEYS.commercial)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <SelectField label="BuyBox" value={filters?.buyBoxWin} onChange={(value) => updateFilter('buyBoxWin', value)} options={[{ value: 'true', label: 'Won (Own)' }, { value: 'false', label: 'Lost (Other)' }]} />
              <SelectField label="Active Deal" value={filters?.hasDeal} onChange={(value) => updateFilter('hasDeal', value)} options={[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} />
              <SelectField label="Ads Active" value={filters?.ads} onChange={(value) => updateFilter('ads', value)} options={[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} />
              <SelectField label="Deal Type" value={filters?.dealAccessType} onChange={(value) => updateFilter('dealAccessType', value)} options={[{ value: 'ALL', label: 'ALL' }, { value: 'PRIME', label: 'PRIME' }]} />
              <SelectField label="Price Dispute" value={filters?.priceDispute} onChange={(value) => updateFilter('priceDispute', value)} placeholder="All ASINs" options={[{ value: 'true', label: 'Disputed Only' }, { value: 'false', label: 'Non-Disputed' }]} />
            </div>
            <RangeField label="Price Range (₹)" minKey="minPrice" maxKey="maxPrice" filters={filters} updateFilter={updateFilter} />
            <RangeField label="Review Count Range" minKey="minReviewCount" maxKey="maxReviewCount" filters={filters} updateFilter={updateFilter} />
          </div>
        </FilterSection>

        <div className="asin-filter-section__divider" />

        <FilterSection
          title="Content"
          count={countActiveFilterValues(filters, FILTER_SECTION_KEYS.content)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <SelectField label="A+ Content" value={filters?.hasAplus} onChange={(value) => updateFilter('hasAplus', value)} options={[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} />
              <SelectField label="Video" value={filters?.hasVideo} onChange={(value) => updateFilter('hasVideo', value)} options={[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} />
            </div>
            <RangeField label="Images Count" minKey="minImagesCount" maxKey="maxImagesCount" filters={filters} updateFilter={updateFilter} />
            <RangeField label="Bullet Points" minKey="minBulletPoints" maxKey="maxBulletPoints" filters={filters} updateFilter={updateFilter} />
          </div>
        </FilterSection>

        <div className="asin-filter-section__divider" />

        <FilterSection
          title="Tags/Age"
          count={countActiveFilterValues(filters, FILTER_SECTION_KEYS.tagsAge)}
        >
          <div>
            <FilterLabel>Tags</FilterLabel>
            <Input.Search size="small" placeholder="Search tags..." value={tagSearch} onChange={(event) => setTagSearch(event.target.value)} style={{ ...CONTROL_STYLE, marginBottom: 10 }} />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {(options.tags || [])
                .filter((tag) => typeof tag === 'string' && tag.toLowerCase().includes((tagSearch || '').toLowerCase()))
                .map((tag) => {
                  const active = selectedTags.includes(tag);
                  return (
                    <ToggleTag
                      key={tag}
                      active={active}
                      onClick={() => updateFilter('selectedTags', active ? selectedTags.filter((item) => item !== tag) : [...selectedTags, tag])}
                    >
                      {tag}
                    </ToggleTag>
                  );
                })}
            </div>
          </div>
          <div style={{ marginTop: 16 }}>
            <FilterLabel>Listing Age</FilterLabel>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 16 }}>
              {[
                { label: 'New (<30D)', value: '30' },
                { label: '30-60D', value: '60' },
                { label: '60-90D', value: '90' },
                { label: '90-180D', value: '180' },
                { label: '180-365D', value: '365' },
                { label: '365+ Days', value: '365+' }
              ].map((option) => (
                <ToggleTag
                  key={option.value}
                  active={filters?.ageFilter === option.value}
                  onClick={() => updateFilter('ageFilter', filters?.ageFilter === option.value ? '' : option.value)}
                >
                  {option.label}
                </ToggleTag>
              ))}
            </div>
            <FilterLabel>Release Date Range</FilterLabel>
            <div style={{ display: 'flex', gap: 8 }}>
              <Input size="small" type="date" value={filters?.minReleaseDate || ''} onChange={(event) => updateFilter('minReleaseDate', event.target.value)} aria-label="Release date minimum" style={{ ...CONTROL_STYLE, flex: 1 }} />
              <Input size="small" type="date" value={filters?.maxReleaseDate || ''} onChange={(event) => updateFilter('maxReleaseDate', event.target.value)} aria-label="Release date maximum" style={{ ...CONTROL_STYLE, flex: 1 }} />
            </div>
          </div>
        </FilterSection>
      </div>

      <div className="asin-filter-drawer__footer" style={{ padding: '12px 20px', borderTop: '1px solid var(--bg-active)', background: '#fafafa', display: 'flex', gap: 8, flexShrink: 0, position: 'sticky', bottom: 0, zIndex: 1 }}>
        <Button size="small" onClick={resetFilters} style={{ borderRadius: 'var(--radius-md)', fontWeight: 600, height: 32, flex: 1 }}>Reset</Button>
        <Button size="small" onClick={onClose} style={{ borderRadius: 'var(--radius-md)', fontWeight: 600, height: 32, flex: 1 }}>Cancel</Button>
        <Button size="small" type="primary" onClick={handleApplyFilters} style={{ borderRadius: 'var(--radius-md)', fontWeight: 600, height: 32, flex: 1, background: 'var(--text-primary)', borderColor: 'var(--text-primary)' }}>Apply Filters</Button>
      </div>
    </Drawer>
  );
}
