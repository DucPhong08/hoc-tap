export class PaginatedResponseDto<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNext?: boolean;

  constructor(data: T[], total: number, page: number, limit: number) {
    this.data = data;
    this.total = total;
    this.page = page;
    this.limit = limit;
    this.totalPages = total >= 0 ? Math.ceil(total / limit) : -1;
    this.hasNext = total >= 0 ? page * limit < total : undefined;
  }
}
