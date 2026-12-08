function validateBody(schema) {
    return (req, res, next) => {
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
            const issues = parsed.error.issues || parsed.error.errors || [];
            return res.status(400).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: 'Request body validation failed.',
                    details: issues.map(issue => ({
                        path: Array.isArray(issue.path) ? issue.path.join('.') : '',
                        message: issue.message
                    }))
                }
            });
        }

        req.validatedBody = parsed.data;
        return next();
    };
}

module.exports = {
    validateBody
};
