export interface Pagination {
  page: number;
  currentPage: number;
  limit: number;
  total: number;
  totalItems: number;
  totalPages: number;
}

export function getPagination(
  page: number,
  limit: number
): { page: number; limit: number; skip: number } {
  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

export function buildPagination(
  page: number,
  limit: number,
  total: number
): Pagination {
  const totalPages = total === 0 ? 0 : Math.ceil(total / limit);
  return {
    page,
    currentPage: page,
    limit,
    total,
    totalItems: total,
    totalPages,
  };
}
