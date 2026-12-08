const test = require("node:test");
const assert = require("node:assert/strict");

const {
    verifyHealth
} = require("../src/health");

test("marks an endpoint healthy when it returns HTTP 200", async () => {
    const result = await verifyHealth({
        baseUrl: "http://127.0.0.1:8001",
        endpoints: ["/health"],
        fetchImpl: async () => ({
            ok: true,
            status: 200
        })
    });

    assert.equal(result.status, "healthy");
    assert.equal(result.checks.length, 1);
    assert.equal(result.checks[0].status, "healthy");
    assert.equal(result.checks[0].httpStatus, 200);
    assert.equal(result.checks[0].attempts, 1);
});

test("retries a failed request and succeeds", async () => {
    let calls = 0;

    const result = await verifyHealth({
        baseUrl: "http://127.0.0.1:8001",
        endpoints: ["/health"],
        attempts: 3,
        intervalMs: 0,
        fetchImpl: async () => {
            calls++;

            if (calls < 3) {
                return {
                    ok: false,
                    status: 503
                };
            }

            return {
                ok: true,
                status: 200
            };
        }
    });

    assert.equal(result.status, "healthy");
    assert.equal(calls, 3);
    assert.equal(result.checks[0].attempts, 3);
});

test("marks an endpoint unhealthy after all retries fail", async () => {
    let calls = 0;

    const result = await verifyHealth({
        baseUrl: "http://127.0.0.1:8001",
        endpoints: ["/health"],
        attempts: 3,
        intervalMs: 0,
        fetchImpl: async () => {
            calls++;

            return {
                ok: false,
                status: 503
            };
        }
    });

    assert.equal(result.status, "unhealthy");
    assert.equal(calls, 3);
    assert.equal(result.checks[0].attempts, 3);
    assert.equal(result.checks[0].error, "HTTP 503");
});

test("handles network errors and retries", async () => {
    let calls = 0;

    const result = await verifyHealth({
        baseUrl: "http://127.0.0.1:8001",
        endpoints: ["/health"],
        attempts: 2,
        intervalMs: 0,
        fetchImpl: async () => {
            calls++;
            throw new Error("Connection refused");
        }
    });

    assert.equal(result.status, "unhealthy");
    assert.equal(calls, 2);
    assert.equal(result.checks[0].error, "Connection refused");
});

test("checks multiple endpoints", async () => {
    const result = await verifyHealth({
        baseUrl: "http://127.0.0.1:8001",
        endpoints: ["/", "/health"],
        fetchImpl: async url => ({
            ok: true,
            status: url.endsWith("/health") ? 200 : 200
        })
    });

    assert.equal(result.status, "healthy");
    assert.equal(result.checks.length, 2);
    assert.equal(
        result.checks[0].url,
        "http://127.0.0.1:8001/"
    );
    assert.equal(
        result.checks[1].url,
        "http://127.0.0.1:8001/health"
    );
});

test("rejects unsupported URL protocols", async () => {
    await assert.rejects(
        verifyHealth({
            baseUrl: "ftp://127.0.0.1:8001",
            endpoints: ["/health"],
            fetchImpl: async () => ({ ok: true, status: 200 })
        }),
        /HTTP or HTTPS/
    );
});

test("rejects endpoints that do not start with a slash", async () => {
    await assert.rejects(
        verifyHealth({
            baseUrl: "http://127.0.0.1:8001",
            endpoints: ["health"],
            fetchImpl: async () => ({ ok: true, status: 200 })
        }),
        /must start/
    );
});

test("rejects invalid retry configuration", async () => {
    await assert.rejects(
        verifyHealth({
            baseUrl: "http://127.0.0.1:8001",
            endpoints: ["/health"],
            attempts: 0,
            fetchImpl: async () => ({ ok: true, status: 200 })
        }),
        /positive integer/
    );
});