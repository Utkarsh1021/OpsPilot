const metricsState = {
    startedAt: Date.now(),
    totalRequests: 0,
    totalErrors: 0,
    statusCounts: new Map(),
    routeDurationsMs: []
};

function metricsMiddleware(req, res, next) {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
        const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
        metricsState.totalRequests += 1;
        if (res.statusCode >= 500) {
            metricsState.totalErrors += 1;
        }
        const key = `${req.method} ${res.statusCode}`;
        metricsState.statusCounts.set(key, (metricsState.statusCounts.get(key) || 0) + 1);
        metricsState.routeDurationsMs.push(durationMs);
        if (metricsState.routeDurationsMs.length > 500) {
            metricsState.routeDurationsMs.shift();
        }
    });
    next();
}

function getApiMetricsSummary() {
    const samples = metricsState.routeDurationsMs;
    const avgLatencyMs = samples.length
        ? Number((samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(2))
        : 0;
    const errorRatePercent = metricsState.totalRequests > 0
        ? Number(((metricsState.totalErrors / metricsState.totalRequests) * 100).toFixed(2))
        : 0;

    return {
        uptimeSeconds: Math.floor((Date.now() - metricsState.startedAt) / 1000),
        totalRequests: metricsState.totalRequests,
        totalErrors: metricsState.totalErrors,
        errorRatePercent,
        avgLatencyMs
    };
}

function renderPrometheusMetrics() {
    const summary = getApiMetricsSummary();
    const lines = [
        '# HELP opspilot_api_requests_total Total HTTP requests handled by OpsPilot API',
        '# TYPE opspilot_api_requests_total counter',
        `opspilot_api_requests_total ${summary.totalRequests}`,
        '# HELP opspilot_api_errors_total Total HTTP 5xx errors returned by OpsPilot API',
        '# TYPE opspilot_api_errors_total counter',
        `opspilot_api_errors_total ${summary.totalErrors}`,
        '# HELP opspilot_api_avg_latency_ms Average recent HTTP request latency in milliseconds',
        '# TYPE opspilot_api_avg_latency_ms gauge',
        `opspilot_api_avg_latency_ms ${summary.avgLatencyMs}`,
        '# HELP opspilot_api_uptime_seconds OpsPilot API process uptime in seconds',
        '# TYPE opspilot_api_uptime_seconds gauge',
        `opspilot_api_uptime_seconds ${summary.uptimeSeconds}`
    ];

    return `${lines.join('\n')}\n`;
}

module.exports = {
    metricsMiddleware,
    getApiMetricsSummary,
    renderPrometheusMetrics
};
