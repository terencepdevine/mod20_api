import { Response } from 'express';
import { toApiJson } from './respond';

const AppError = require('./appError');

/**
 * What every list route takes beside its own filters (ListQuery in
 * @mod20/types): ?search=, ?sort=, ?limit= and ?page=.
 */

export const LIST_LIMIT_MAX = 200;
export const SEARCH_MAX_LENGTH = 100;

type SortOrder = 1 | -1;
export type ListSort = Record<string, SortOrder>;

export interface ListOptions {
  // Query sort fields and the stored field each sorts by ({ name: 'name' })
  sortFields: Record<string, string>;
  // The order without ?sort=
  defaultSort: ListSort;
  // The stored fields ?search= looks in; the name by default
  searchFields?: string[];
}

/** A list kept in an order of its own (abilities, skills, tracks, a system list) */
export const ORDERED_LIST: ListOptions = { sortFields: { order: 'order', name: 'name' }, defaultSort: { order: 1, name: 1 } };

export interface ParsedListQuery {
  search: Record<string, unknown>; // A filter: {} without ?search=
  sort: ListSort;
  paging: { limit: number; page: number } | null; // null: every record
}

/** A text with every regex special character escaped, so it matches itself */
export const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A query value sent once, as text; undefined when it isn't sent
const single = (query: Record<string, unknown>, name: string): string | undefined => {
  const value = query[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new AppError(`${name} must be sent once`, 400);
  return value;
};

// A whole number of at least min (and at most max), or a 400
const wholeNumber = (value: string, name: string, min: number, max?: number): number => {
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < min || (max !== undefined && number > max)) {
    throw new AppError(`${name} must be a whole number from ${min}${max !== undefined ? ` to ${max}` : ' up'}`, 400);
  }
  return number;
};

/**
 * Parses ?search=, ?sort=, ?limit= and ?page=, or throws a 400 that says
 * what is wrong
 */
export const parseListQuery = (query: Record<string, unknown>, options: ListOptions): ParsedListQuery => {
  const { sortFields, defaultSort, searchFields = ['name'] } = options;

  const searchText = single(query, 'search')?.trim();
  if (searchText && searchText.length > SEARCH_MAX_LENGTH) {
    throw new AppError(`search must have ${SEARCH_MAX_LENGTH} characters or fewer`, 400);
  }
  const pattern = searchText ? { $regex: escapeRegex(searchText), $options: 'i' } : undefined;
  const search = !pattern
    ? {}
    : searchFields.length === 1
      ? { [searchFields[0]]: pattern }
      : { $or: searchFields.map((field) => ({ [field]: pattern })) };

  let sort: ListSort = defaultSort;
  const sortText = single(query, 'sort');
  if (sortText !== undefined) {
    const allowed = Object.keys(sortFields);
    sort = {};
    for (const entry of sortText.split(',')) {
      const descending = entry.startsWith('-');
      const name = descending ? entry.slice(1) : entry;
      if (!allowed.includes(name)) throw new AppError(`sort must be one or more of ${allowed.join(', ')} (a leading - sorts descending)`, 400);
      if (sortFields[name] in sort) throw new AppError(`sort has "${name}" twice`, 400);
      sort[sortFields[name]] = descending ? -1 : 1;
    }
  }
  // Records that sort the same keep one order, so pages don't overlap
  if (!('_id' in sort)) sort = { ...sort, _id: 1 };

  const limitText = single(query, 'limit');
  const pageText = single(query, 'page');
  if (pageText !== undefined && limitText === undefined) throw new AppError('page needs a limit', 400);
  const paging =
    limitText === undefined
      ? null
      : {
          limit: wholeNumber(limitText, 'limit', 1, LIST_LIMIT_MAX),
          page: pageText === undefined ? 1 : wholeNumber(pageText, 'page', 1)
        };

  return { search, sort, paging };
};

/** A query value sent once, as text (a filter), or undefined; a 400 otherwise */
export const queryText = (query: Record<string, unknown>, name: string): string | undefined => {
  const value = single(query, name);
  if (value === '') throw new AppError(`${name} can't be empty`, 400);
  return value;
};

/** ?name=true or false, or undefined; a 400 otherwise */
export const queryBoolean = (query: Record<string, unknown>, name: string): boolean | undefined => {
  const value = single(query, name);
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new AppError(`${name} must be true or false`, 400);
};

/** The first gallery image of a record (lowest orderby), for its summary */
export const firstImageId = (images: Array<{ imageId: string; orderby: number }> | undefined): string | undefined =>
  images?.length ? [...images].sort((a, b) => a.orderby - b.orderby)[0].imageId : undefined;

/** The page fields beside results, with a limit */
export interface PageInfo {
  total: number;
  page: number;
  pages: number;
}

export interface ListResult<T> {
  records: T[];
  page: PageInfo | null;
}

/** The records for one page (or every record), and the page fields */
const pageOf = async <T>(
  run: (skip: number, limit: number | null) => Promise<T[]>,
  count: () => Promise<number>,
  paging: ParsedListQuery['paging']
): Promise<ListResult<T>> => {
  if (!paging) return { records: await run(0, null), page: null };
  const { limit, page } = paging;
  const [records, total] = await Promise.all([run((page - 1) * limit, limit), count()]);
  return { records, page: { total, page, pages: Math.ceil(total / limit) } };
};

interface FindQuery<T> extends PromiseLike<T[]> {
  sort(sort: ListSort): this;
  skip(skip: number): this;
  limit(limit: number): this;
}

/**
 * Finds a list: the filter and the search, sorted, one page or all.
 * makeQuery starts the query (find with its fields, populates and options).
 */
// Any model: only its count is used here
interface CountingModel {
  countDocuments(filter: Record<string, unknown>): { exec(): Promise<number> };
}

export const findList = <T>(
  model: CountingModel,
  filter: Record<string, unknown>,
  list: ParsedListQuery,
  makeQuery: (filter: Record<string, unknown>) => FindQuery<T>
): Promise<ListResult<T>> => {
  const where = { ...filter, ...list.search };
  return pageOf(
    async (skip, limit) => {
      const query = makeQuery(where).sort(list.sort);
      return limit === null ? query : query.skip(skip).limit(limit);
    },
    () => model.countDocuments(where).exec(),
    list.paging
  );
};

/**
 * Sends a list: { status, results, data }, with total, page and pages when
 * a limit was sent, and anything extra beside them (included words)
 */
export const sendListResult = (res: Response, { records, page }: ListResult<unknown>, extra: Record<string, unknown> = {}): void => {
  res.status(200).json({
    status: 'success',
    results: records.length,
    ...page,
    ...Object.fromEntries(Object.entries(extra).map(([key, value]) => [key, toApiJson(value)])),
    data: toApiJson(records)
  });
};
