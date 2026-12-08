function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function validateOptions({
    baseUrl,
    endpoints,
    attempts,
    intervalMs,
    timeoutMs,
    fetchImpl
}) {
    let parsedBaseUrl;

    try {
        parsedBaseUrl = new URL(baseUrl);
    } catch {
        throw new Error("Health baseUrl must be a valid URL.");
    }

    if (!["http:", "https:"].includes(parsedBaseUrl.protocol)) {
        throw new Error("Health baseUrl must use HTTP or HTTPS.");
    }

    if (parsedBaseUrl.username || parsedBaseUrl.password) {
        throw new Error("Health baseUrl must not contain credentials.");
    }

    if (parsedBaseUrl.search || parsedBaseUrl.hash) {
        throw new Error(
            "Health baseUrl must not contain query parameters or fragments."
        );
    }

    if (!Array.isArray(endpoints) || endpoints.length === 0) {
        throw new Error("At least one health endpoint is required.");
    }

    if (!endpoints.every(endpoint =>
        typeof endpoint === "string" && endpoint.startsWith("/")
    )) {
        throw new Error("Every health endpoint must start with '/'.");
    }

    if (!Number.isInteger(attempts) || attempts < 1) {
        throw new Error("Attempts must be a positive integer.");
    }

    if (!Number.isFinite(intervalMs) || intervalMs < 0) {
        throw new Error("Interval must be a non-negative number.");
    }

    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error("Timeout must be a positive number.");
    }

    if (typeof fetchImpl !== "function") {
        throw new Error("A valid fetch implementation is required.");
    }

    return parsedBaseUrl;
}

async function checkEndpoint({
    endpoint,
    url,
    attempts,
    intervalMs,
    timeoutMs,
    fetchImpl
}) {
    const startedAt = Date.now();
    let lastError = null;
    let lastStatusCode = null;

    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            const response = await fetchImpl(url, {
                method: "GET",
                signal: AbortSignal.timeout(timeoutMs)
            });

            lastStatusCode = response.status;

            if (response.ok) {
                return {
                    endpoint,
                    url,
                    status: "healthy",
                    attempts: attempt,
                    httpStatus: response.status,
                    durationMs: Date.now() - startedAt,
                    error: null
                };
            }

            lastError = `HTTP ${response.status}`;
        } catch (error) {
            lastError = error.message || "Health request failed.";
        }

        if (attempt < attempts && intervalMs > 0) {
            await sleep(intervalMs);
        }
    }

    return {
        endpoint,
        url,
        status: "unhealthy",
        attempts,
        httpStatus: lastStatusCode,
        durationMs: Date.now() - startedAt,
        error: lastError
    };
}

async function verifyHealth({
    baseUrl,
    endpoints,
    attempts = 5,
    intervalMs = 1000,
    timeoutMs = 3000,
    fetchImpl = globalThis.fetch
}) {
    const parsedBaseUrl = validateOptions({
        baseUrl,
        endpoints,
        attempts,
        intervalMs,
        timeoutMs,
        fetchImpl
    });

    const startedAt = new Date();
    const startTime = Date.now();

    const checks = [];

    for (const endpoint of endpoints) {
        const url = new URL(endpoint, parsedBaseUrl).toString();

        const result = await checkEndpoint({
            endpoint,
            url,
            attempts,
            intervalMs,
            timeoutMs,
            fetchImpl
        });

        checks.push(result);
    }

    const healthy = checks.every(check => check.status === "healthy");

    return {
        status: healthy ? "healthy" : "unhealthy",
        baseUrl: parsedBaseUrl.origin,
        startedAt: startedAt.toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - startTime,
        checks
    };
}

module.exports = {
    verifyHealth
};