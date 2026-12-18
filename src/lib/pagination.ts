export interface Pagination {
  page: number;
  limit: number;
  total: number;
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
  return {
    page,
    limit,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / limit),
  };
}
