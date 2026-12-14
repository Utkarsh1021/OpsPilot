const { getConfig } = require('../config/env');

const JOB_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,120}$/;

function buildAuthHeaders(username, token) {
    if (!username || !token) {
        return {};
    }
    const encoded = Buffer.from(`${username}:${token}`).toString('base64');
    return { Authorization: `Basic ${encoded}` };
}

async function fetchWithTimeout(url, options = {}, fetchImpl = globalThis.fetch, timeoutMs = 8000) {
    return fetchImpl(url, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs)
    });
}

async function getJenkinsStatus({ fetchImpl = globalThis.fetch } = {}) {
    const { integrations } = getConfig();
    const baseUrl = (integrations.jenkinsUrl || '').replace(/\/+$/, '');
    const hasCredentials = Boolean(integrations.jenkinsUser && integrations.jenkinsToken);

    if (!baseUrl) {
        return {
            configured: false,
            available: false,
            authenticated: false,
            url: '',
            error: 'JENKINS_URL is not configured.',
            jobs: []
        };
    }

    const headers = buildAuthHeaders(integrations.jenkinsUser, integrations.jenkinsToken);

    try {
        const response = await fetchWithTimeout(
            `${baseUrl}/api/json?tree=mode,nodeDescription,numExecutors,jobs[name,color,url,lastBuild[number,result,timestamp,duration]]`,
            { headers },
            fetchImpl
        );

        if (response.status === 401 || response.status === 403) {
            return {
                configured: hasCredentials,
                available: true,
                authenticated: false,
                url: baseUrl,
                statusCode: response.status,
                error: hasCredentials
                    ? `Jenkins rejected credentials (HTTP ${response.status}).`
                    : 'Jenkins reachable but authentication credentials (JENKINS_USER / JENKINS_API_TOKEN) are required.',
                jobs: []
            };
        }

        if (!response.ok) {
            return {
                configured: hasCredentials,
                available: false,
                authenticated: false,
                url: baseUrl,
                statusCode: response.status,
                error: `Jenkins returned HTTP ${response.status}`,
                jobs: []
            };
        }

        const data = await response.json();
        return {
            configured: true,
            available: true,
            authenticated: true,
            url: baseUrl,
            mode: data.mode,
            numExecutors: data.numExecutors,
            jobs: Array.isArray(data.jobs) ? data.jobs : []
        };
    } catch (error) {
        return {
            configured: hasCredentials,
            available: false,
            authenticated: false,
            url: baseUrl,
            error: error.message,
            jobs: []
        };
    }
}

async function getJenkinsJobLogs(jobName, buildNumber = 'lastBuild', { fetchImpl = globalThis.fetch } = {}) {
    if (!JOB_NAME_PATTERN.test(jobName)) {
        throw new Error('Invalid Jenkins job name.');
    }
    if (buildNumber !== 'lastBuild' && !/^[1-9]\d*$/.test(String(buildNumber))) {
        throw new Error('Invalid Jenkins build number.');
    }

    const { integrations } = getConfig();
    const baseUrl = integrations.jenkinsUrl.replace(/\/+$/, '');
    const headers = buildAuthHeaders(integrations.jenkinsUser, integrations.jenkinsToken);

    const response = await fetchWithTimeout(
        `${baseUrl}/job/${encodeURIComponent(jobName)}/${buildNumber}/consoleText`,
        { headers },
        fetchImpl
    );

    if (!response.ok) {
        throw new Error(`Unable to retrieve Jenkins logs (HTTP ${response.status}).`);
    }

    const text = await response.text();
    return {
        jobName,
        buildNumber,
        log: text
    };
}

async function getJenkinsQueueItem(queueUrlOrId, { fetchImpl = globalThis.fetch } = {}) {
    let queueId = String(queueUrlOrId || '').trim();
    const match = /\/queue\/item\/(\d+)\/?/.exec(queueId);
    if (match) {
        queueId = match[1];
    }
    if (!/^\d+$/.test(queueId)) {
        throw new Error('Invalid Jenkins queue item ID.');
    }

    const { integrations } = getConfig();
    const baseUrl = integrations.jenkinsUrl.replace(/\/+$/, '');
    const headers = buildAuthHeaders(integrations.jenkinsUser, integrations.jenkinsToken);

    const response = await fetchWithTimeout(
        `${baseUrl}/queue/item/${queueId}/api/json`,
        { headers },
        fetchImpl
    );

    if (!response.ok) {
        throw new Error(`Unable to retrieve Jenkins queue item (HTTP ${response.status}).`);
    }

    const data = await response.json();
    return {
        id: Number(queueId),
        blocked: Boolean(data.blocked),
        buildable: Boolean(data.buildable),
        stuck: Boolean(data.stuck),
        cancelled: Boolean(data.cancelled),
        why: data.why || null,
        executable: data.executable
            ? {
                number: data.executable.number,
                url: data.executable.url || null
            }
            : null
    };
}

async function getJenkinsBuildStatus(jobName, buildNumber = 'lastBuild', { fetchImpl = globalThis.fetch } = {}) {
    if (!JOB_NAME_PATTERN.test(jobName)) {
        throw new Error('Invalid Jenkins job name.');
    }
    if (buildNumber !== 'lastBuild' && !/^[1-9]\d*$/.test(String(buildNumber))) {
        throw new Error('Invalid Jenkins build number.');
    }

    const { integrations } = getConfig();
    const baseUrl = integrations.jenkinsUrl.replace(/\/+$/, '');
    const headers = buildAuthHeaders(integrations.jenkinsUser, integrations.jenkinsToken);

    const response = await fetchWithTimeout(
        `${baseUrl}/job/${encodeURIComponent(jobName)}/${buildNumber}/api/json?tree=number,result,building,duration,estimatedDuration,timestamp,url,fullDisplayName`,
        { headers },
        fetchImpl
    );

    if (!response.ok) {
        throw new Error(`Unable to retrieve Jenkins build status (HTTP ${response.status}).`);
    }

    const data = await response.json();
    return {
        available: true,
        jobName,
        buildNumber: data.number ?? buildNumber,
        building: Boolean(data.building),
        result: data.result || (data.building ? 'IN_PROGRESS' : null),
        duration: data.duration ?? null,
        estimatedDuration: data.estimatedDuration ?? null,
        timestamp: data.timestamp ?? null,
        url: data.url || null,
        fullDisplayName: data.fullDisplayName || null
    };
}

async function triggerJenkinsJob(
    jobName,
    parameters = {},
    { fetchImpl = globalThis.fetch, trackBuild = false, pollAttempts = 5, pollIntervalMs = 1500 } = {}
) {
    if (!JOB_NAME_PATTERN.test(jobName)) {
        throw new Error('Invalid Jenkins job name.');
    }

    const { integrations } = getConfig();
    if (!integrations.jenkinsUser || !integrations.jenkinsToken) {
        throw new Error('Jenkins API credentials (JENKINS_USER and JENKINS_API_TOKEN) are not configured.');
    }

    const baseUrl = integrations.jenkinsUrl.replace(/\/+$/, '');
    const headers = {
        ...buildAuthHeaders(integrations.jenkinsUser, integrations.jenkinsToken)
    };

    try {
        const crumbRes = await fetchWithTimeout(`${baseUrl}/crumbIssuer/api/json`, { headers }, fetchImpl);
        if (crumbRes.ok) {
            const crumb = await crumbRes.json();
            if (crumb?.crumbRequestField && crumb?.crumb) {
                headers[crumb.crumbRequestField] = crumb.crumb;
            }
        }
    } catch {
        // Proceed if crumb issuer is disabled
    }

    const hasParams = parameters && Object.keys(parameters).length > 0;
    const endpoint = hasParams
        ? `${baseUrl}/job/${encodeURIComponent(jobName)}/buildWithParameters`
        : `${baseUrl}/job/${encodeURIComponent(jobName)}/build`;

    const body = hasParams ? new URLSearchParams(parameters).toString() : undefined;
    if (hasParams) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }

    const response = await fetchWithTimeout(
        endpoint,
        { method: 'POST', headers, body },
        fetchImpl,
        15000
    );

    if (!response.ok) {
        throw new Error(`Jenkins trigger failed with HTTP ${response.status}.`);
    }

    const queueLocation = response.headers?.get?.('location') || null;
    const queueMatch = queueLocation ? /\/queue\/item\/(\d+)\/?/.exec(queueLocation) : null;
    const queueId = queueMatch ? Number(queueMatch[1]) : null;
    let buildNumber = null;
    let buildUrl = null;

    if (trackBuild && queueId) {
        for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
            try {
                const qItem = await getJenkinsQueueItem(queueId, { fetchImpl });
                if (qItem.executable?.number) {
                    buildNumber = qItem.executable.number;
                    buildUrl = qItem.executable.url || null;
                    break;
                }
                if (qItem.cancelled) {
                    break;
                }
            } catch {
                // Ignore transient queue lookup errors
            }
            if (attempt < pollAttempts - 1 && pollIntervalMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
            }
        }
    }

    return {
        triggered: true,
        jobName,
        queueLocation,
        queueId,
        buildNumber,
        buildUrl
    };
}

async function getJenkinsPipelineStages(jobName, buildNumber = 'lastBuild', { fetchImpl = globalThis.fetch } = {}) {
    if (!JOB_NAME_PATTERN.test(jobName)) {
        throw new Error('Invalid Jenkins job name.');
    }
    if (buildNumber !== 'lastBuild' && !/^[1-9]\d*$/.test(String(buildNumber))) {
        throw new Error('Invalid Jenkins build number.');
    }

    const { integrations } = getConfig();
    const baseUrl = integrations.jenkinsUrl.replace(/\/+$/, '');
    const headers = buildAuthHeaders(integrations.jenkinsUser, integrations.jenkinsToken);

    try {
        const response = await fetchWithTimeout(
            `${baseUrl}/job/${encodeURIComponent(jobName)}/${buildNumber}/wfapi/describe`,
            { headers },
            fetchImpl
        );
        if (!response.ok) {
            return {
                available: false,
                jobName,
                buildNumber,
                stages: [],
                error: `Jenkins pipeline stages unavailable (HTTP ${response.status}).`
            };
        }
        const data = await response.json();
        return {
            available: true,
            jobName,
            buildNumber: data.id || buildNumber,
            status: data.status || null,
            durationMillis: data.durationMillis ?? null,
            stages: Array.isArray(data.stages)
                ? data.stages.map(s => ({
                    id: s.id,
                    name: s.name,
                    status: s.status,
                    durationMillis: s.durationMillis
                }))
                : []
        };
    } catch (error) {
        return {
            available: false,
            jobName,
            buildNumber,
            stages: [],
            error: error.message
        };
    }
}

module.exports = {
    getJenkinsStatus,
    getJenkinsJobLogs,
    getJenkinsPipelineStages,
    getJenkinsQueueItem,
    getJenkinsBuildStatus,
    triggerJenkinsJob
};
