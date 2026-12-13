// Checks every Shopify Admin GraphQL operation in worker.js against Shopify's
// published schema for the API version the bridge uses (downloaded from shopify.dev).
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { buildClientSchema, getIntrospectionQuery, parse, validate, TypeInfo, visit, visitWithTypeInfo } from 'graphql';
const src = readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const ver = src.match(/SHOPIFY_API_VERSION = '([^']+)'/)[1];
const cache = new URL(`./admin-schema-${ver}.json`, import.meta.url);
if (!existsSync(cache)) {
  const r = await fetch(`https://shopify.dev/admin-graphql-direct-proxy/${ver}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: getIntrospectionQuery() }) });
  if (!r.ok) { console.log(`Skipped: could not download the ${ver} schema (HTTP ${r.status}).`); process.exit(0); }
  writeFileSync(cache, await r.text());
}
const schema = buildClientSchema(JSON.parse(readFileSync(cache, 'utf8')).data);
const fields = src.match(/const ORDER_FIELDS = `([\s\S]*?)`;/)[1].replace('${METAFIELD_NS}', 'paygate').replace('${METAFIELD_KEY}', 'payment');
const ops = [...src.matchAll(/gql\(cfg, env, [`'](\{[\s\S]*?\}|query[\s\S]*?\}|mutation[\s\S]*?\})[`']/g)].map(m => m[1].replace('${ORDER_FIELDS}', fields));
let bad = 0;
for (const q of ops) {
  const doc = parse(q);
  for (const e of validate(schema, doc)) { bad++; console.log('INVALID:', e.message); }
  const ti = new TypeInfo(schema);
  visit(doc, visitWithTypeInfo(ti, { Field() { const f = ti.getFieldDef(); if (f && f.deprecationReason) { bad++; console.log('DEPRECATED:', f.name, f.deprecationReason); } } }));
}
console.log(`${ops.length} Shopify Admin API ${ver} operations checked, ${bad} problems.`);
process.exit(bad ? 1 : 0);
