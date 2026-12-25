const assert = require('node:assert/strict');
const SwaggerParser = require('@apidevtools/swagger-parser');
const Ajv = require('ajv');
const formats = require('ajv-formats');

// Compile schemas once. Prefer literal routes such as /invoices/ageing over /invoices/{id}.
module.exports = async function contract() {
  const api = await SwaggerParser.validate('docs/openapi.yaml', {
    resolve: { external: false },
  });
  const ajv = formats(new Ajv({ strict: false, allErrors: true }));
  const routes = Object.entries(api.paths).map(([path, item]) => {
    const operations = new Map();
    for (const [method, operation] of Object.entries(item)) {
      if (!operation.responses) continue;
      for (const [code, response] of Object.entries(operation.responses)) {
        const schema = response.content?.['application/json']?.schema;
        if (schema) operations.set(method + code, ajv.compile(schema));
      }
    }
    return { path, operations, parts: path.split('/') };
  });
  return (method, url, status, body) => {
    if (status < 200 || status >= 300) return;
    const path = '/' + url.split('?')[0];
    const parts = path.split('/');
    const route =
      routes.find((r) => r.path === path) ??
      routes.find(
        (r) =>
          r.parts.length === parts.length &&
          r.parts.every((p, i) => p.startsWith('{') || p === parts[i]),
      );
    const validate = route?.operations.get(method.toLowerCase() + status);
    assert.ok(validate, `Missing schema for ${method} ${path} ${status}`);
    assert.ok(
      validate(body),
      `${method} ${route.path}: ${ajv.errorsText(validate.errors)}`,
    );
  };
};
