const { logger } = require('../utils/logger');

function notFoundHandler(req, res) {
    return res.status(404).json({
        success: false,
        error: {
            code: 'NOT_FOUND',
            message: `Route not found: ${req.method} ${req.originalUrl}`
        }
    });
}

function errorHandler(err, req, res, _next) {
    if (err.code === '22P02') {
        return res.status(400).json({
            success: false,
            error: {
                code: 'INVALID_IDENTIFIER',
                message: 'Invalid identifier format.'
            }
        });
    }

    const status = Number.isInteger(err.statusCode) ? err.statusCode : 500;
    const code = err.code || (status === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR');

    logger.error('API request error', {
        method: req.method,
        path: req.originalUrl,
        status,
        code,
        error: err.message
    });

    return res.status(status).json({
        success: false,
        error: {
            code,
            message: status >= 500
                ? 'An unexpected internal error occurred.'
                : err.message
        }
    });
}

module.exports = {
    notFoundHandler,
    errorHandler
};
