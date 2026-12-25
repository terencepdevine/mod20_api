import { Response } from 'express';

/**
 * Every response has one shape (ApiItemResponse / ApiListResponse in
 * @mod20/types):
 * - one record: { status: 'success', data: record }
 * - a list: { status: 'success', results, data: record[] }
 * - a delete: 204 with no body
 * Records are sent with `id` only: _id and __v are removed at every depth,
 * whether the data is a document, populated or a .lean() result.
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** A value as JSON, with every _id turned into id and every __v removed */
export const toApiJson = (value: unknown): Json => {
  // Documents, ObjectIds and dates become plain JSON first (their toJSON)
  const plain: Json = value === undefined ? null : JSON.parse(JSON.stringify(value));
  const clean = (node: Json): Json => {
    if (Array.isArray(node)) return node.map(clean);
    if (node === null || typeof node !== 'object') return node;
    const out: { [key: string]: Json } = {};
    if (node._id !== undefined && node.id === undefined) out.id = typeof node._id === 'object' ? clean(node._id) : node._id;
    for (const [key, child] of Object.entries(node)) {
      if (key === '_id' || key === '__v') continue;
      out[key] = clean(child);
    }
    return out;
  };
  return clean(plain);
};

/** One record */
export const sendItem = (res: Response, record: unknown, statusCode = 200): void => {
  res.status(statusCode).json({ status: 'success', data: toApiJson(record) });
};

/** A list of records */
export const sendList = (res: Response, records: unknown[]): void => {
  res.status(200).json({ status: 'success', results: records.length, data: toApiJson(records) });
};

/** A delete: 204, no body */
export const sendDeleted = (res: Response): void => {
  res.status(204).end();
};
