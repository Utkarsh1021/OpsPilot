const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const { getConfig } = require('./config/env');
const { metricsMiddleware } = require('./utils/metrics');
const { createRouter } = require('./routes');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

function createApp() {
    const app = express();
    const config = getConfig();

    const allowedOrigins = config.corsOrigin
        .split(',')
        .map(origin => origin.trim())
        .filter(Boolean);

    app.disable('x-powered-by');
    app.use(helmet());
    app.use(
        cors({
            origin(origin, callback) {
                if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
                    callback(null, true);
                    return;
                }
                callback(new Error('Origin not allowed by CORS'));
            },
            credentials: true
        })
    );
    app.use(
        rateLimit({
            windowMs: config.rateLimit.windowMs,
            max: config.nodeEnv === 'test' ? 5000 : config.rateLimit.max,
            standardHeaders: true,
            legacyHeaders: false
        })
    );
    const defaultJsonParser = express.json({ limit: '1mb' });
    const importJsonParser = express.json({ limit: '25mb' });
    app.use((req, res, next) => {
        if (req.path === '/api/projects/import') {
            return importJsonParser(req, res, next);
        }
        return defaultJsonParser(req, res, next);
    });
    app.use(express.urlencoded({ extended: true, limit: '1mb' }));
    app.use(metricsMiddleware);

    app.use(createRouter());
    app.use(notFoundHandler);
    app.use(errorHandler);

    return app;
}

module.exports = {
    createApp
};
