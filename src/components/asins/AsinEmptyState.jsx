import React from 'react';
import { FilterX, PackageOpen, UsersRound } from 'lucide-react';

const VARIANTS = {
  matches: {
    icon: FilterX,
    title: 'No matching ASINs',
    description: 'Try clearing a filter or broadening the search to see more catalog records.',
    actionLabel: 'Clear filters'
  },
  catalog: {
    icon: PackageOpen,
    title: 'No ASINs in this scope',
    description: 'There are no catalog records for the current seller and marketplace scope.',
    actionLabel: 'Add ASINs'
  },
  parents: {
    icon: UsersRound,
    title: 'No parent groups in this scope',
    description: 'No parent groups match the current marketplace, seller and filter scope.',
    actionLabel: 'Clear filters'
  }
};

export default function AsinEmptyState({ variant = 'catalog', onAction }) {
  const content = VARIANTS[variant] || VARIANTS.catalog;
  const Icon = content.icon;

  return (
    <div className="asin-empty-state">
      <div className="asin-empty-state__icon" aria-hidden="true"><Icon size={28} /></div>
      <h3>{content.title}</h3>
      <p>{content.description}</p>
      {onAction && (
        <button type="button" className="asin-empty-state__action" onClick={onAction}>
          {content.actionLabel}
        </button>
      )}
    </div>
  );
}
