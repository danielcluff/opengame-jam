// Field descriptions for the inspector, read straight off the valibot entity schemas (types, enums, ranges,
// patterns, tuples, defaults), in a JSON-Schema-like shape. Covers the schema kinds zone entities use.

import * as v from 'valibot';
import { Entity } from '@game/engine/zone-schema';

export type JsonSchema = {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  prefixItems?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  default?: unknown;
  minimum?: number;
  exclusiveMinimum?: number;
  maximum?: number;
  exclusiveMaximum?: number;
  pattern?: string;
  items?: JsonSchema;
};

type Node = v.GenericSchema & {
  wrapped?: Node;
  pipe?: readonly { type: string; requirement?: unknown }[];
  literal?: unknown;
  options?: readonly unknown[];
  items?: readonly Node[];
  item?: Node;
  entries?: Record<string, Node>;
};

export function describe(s: Node): JsonSchema {
  if (s.type === 'optional' || s.type === 'exact_optional' || s.type === 'nullish') {
    const d = v.getDefault(s as v.OptionalSchema<v.GenericSchema, unknown>);
    return { ...describe(s.wrapped!), ...(d !== undefined ? { default: d } : {}) };
  }
  const out: JsonSchema = {};
  switch (s.type) {
    case 'number':
    case 'string':
    case 'boolean':
      out.type = s.type;
      break;
    case 'literal':
      out.const = s.literal;
      break;
    case 'picklist':
      out.enum = [...s.options!];
      if (out.enum.every((o) => typeof o === 'string')) out.type = 'string';
      break;
    case 'union':
      out.anyOf = (s.options as Node[]).map(describe);
      break;
    case 'tuple':
    case 'strict_tuple':
      out.type = 'array';
      out.prefixItems = s.items!.map(describe);
      break;
    case 'array':
      out.type = 'array';
      out.items = describe(s.item!);
      break;
    case 'object':
    case 'strict_object':
    case 'loose_object':
      out.type = 'object';
      out.properties = Object.fromEntries(Object.entries(s.entries!).map(([k, e]) => [k, describe(e)]));
      break;
  }
  for (const a of s.pipe?.slice(1) ?? []) {
    const r = a.requirement as number;
    if (a.type === 'integer') out.type = 'integer';
    else if (a.type === 'min_value') out.minimum = r;
    else if (a.type === 'max_value') out.maximum = r;
    else if (a.type === 'gt_value') out.exclusiveMinimum = r;
    else if (a.type === 'lt_value') out.exclusiveMaximum = r;
    else if (a.type === 'regex') out.pattern = (a.requirement as RegExp).source;
  }
  return out;
}

/** Each entity type's fields, by type name. */
export const entitySchemas: Record<string, JsonSchema> = Object.fromEntries(
  Entity.options.map((o) => [o.entries.type.literal, describe(o as unknown as Node)]),
);
