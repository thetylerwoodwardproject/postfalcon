// Validates req.body, or req.query with source 'query' (GET routes).
export function validate(schema, source = 'body') {
  return (req, res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      return res.status(400).json({ error: 'validation_failed', details: result.error.flatten() });
    }
    if (source === 'query') res.locals.query = result.data;
    else req.body = result.data;
    next();
  };
}
