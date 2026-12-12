import mongoose from 'mongoose';
import { uuid } from '../core/util.js';

const { Schema } = mongoose;

export const Decimal128 = Schema.Types.Decimal128;

/** Reusable field shortcuts. */
export const str = (extra = {}) => ({ type: String, ...extra });
export const reqStr = (extra = {}) => ({ type: String, required: true, ...extra });
export const date = (extra = {}) => ({ type: Date, ...extra });
export const money = (extra = {}) => ({ type: Decimal128, ...extra });
export const idRef = (extra = {}) => ({ type: String, ...extra });

/**
 * Build a schema with the conventions shared by every collection:
 *  - `_id` is a UUID string, so ids in URLs/JWTs/API payloads are unchanged from the SQL service
 *  - `created_at` / `updated_at` managed by Mongoose (snake_case to keep the API contract)
 *  - snake_case field names throughout
 */
export function makeSchema(fields, { indexes = [], timestamps = true } = {}) {
  const schema = new Schema(
    { _id: { type: String, default: uuid }, ...fields },
    {
      versionKey: false,
      minimize: false,
      timestamps: timestamps ? { createdAt: 'created_at', updatedAt: 'updated_at' } : false,
    },
  );
  for (const [spec, options] of indexes) schema.index(spec, options);
  return schema;
}

/** Unique index that ignores documents where the field is missing/null (SQL UNIQUE allows many NULLs). */
export const uniqueWhenSet = (field, name) => [
  { [field]: 1 },
  { unique: true, name, partialFilterExpression: { [field]: { $type: 'string' } } },
];

export const unique = (spec, name) => [spec, { unique: true, name }];

export function model(name, collection, schema) {
  return mongoose.models[name] || mongoose.model(name, schema, collection);
}
