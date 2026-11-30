// Every seller read uses the same effective filters. Pagination and ordering
// never change the population used by the statistics endpoint.
export function sellerFilterParams(state) {
  const status = state.statusFilter !== 'all' ? state.statusFilter : state.activeTab;
  return {
    status: status === 'all' ? undefined : status,
    marketplace: state.marketplaceFilter === 'all' ? undefined : state.marketplaceFilter,
    manager: state.managerFilter === 'all' ? undefined : state.managerFilter,
    search: state.search?.trim() || undefined,
  };
}

export function sellerListParams(state) {
  return {
    ...sellerFilterParams(state),
    page: state.page,
    limit: state.limit,
    sortBy: state.sortBy,
    sortOrder: state.sortOrder,
  };
}

export const sellerFilterKey = state => JSON.stringify(sellerFilterParams(state));
export const sellerListKey = state => JSON.stringify(sellerListParams(state));
