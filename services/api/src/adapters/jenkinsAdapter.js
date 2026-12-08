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
    const baseUrl = integrations.jenkinsUrl.replace(/\/+$/, '');
    const headers = buildAuthHeaders(integrations.jenkinsUser, integrations.jenkinsToken);

    try {
        const response = await fetchWithTimeout(
            `${baseUrl}/api/json?tree=mode,nodeDescription,numExecutors,jobs[name,color,url,lastBuild[number,result,timestamp,duration]]`,
            { headers },
            fetchImpl
        );

        if (response.status === 401 || response.status === 403) {
            return {
                available: true,
                authenticated: false,
                url: baseUrl,
                statusCode: response.status,
                error: 'Jenkins reachable but authentication credentials (JENKINS_USER / JENKINS_API_TOKEN) are required.',
                jobs: []
            };
        }

        if (!response.ok) {
            return {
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
            available: true,
            authenticated: true,
            url: baseUrl,
            mode: data.mode,
            numExecutors: data.numExecutors,
            jobs: Array.isArray(data.jobs) ? data.jobs : []
        };
    } catch (error) {
        return {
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

async function triggerJenkinsJob(jobName, parameters = {}, { fetchImpl = globalThis.fetch } = {}) {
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

    return {
        triggered: true,
        jobName,
        queueLocation: response.headers?.get?.('location') || null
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
    triggerJenkinsJob
};
