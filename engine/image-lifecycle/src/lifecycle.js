
const { runDockerBuild } = require('../../docker-build/src/build');

const {
    inspectOpsPilotImage
} = require('../../image-management/src/images');

async function runImageLifecycle({
    configPath,
    tag = 'latest',
    buildImage = runDockerBuild,
    inspectImage = inspectOpsPilotImage
}) {
    if (!configPath || typeof configPath !== 'string') {
        throw new Error('A valid project configuration path is required.');
    }

    let buildResult;

    try {
        // Step 1: Build the Docker image
        buildResult = await buildImage({
            configPath,
            tag
        });

        if (!buildResult || buildResult.status !== 'success') {
            return {
                status: 'failed',
                stage: 'build',
                build: buildResult || null,
                image: null,
                error: 'Docker image build was unsuccessful.'
            };
        }

        // Step 2: Inspect the successfully built image
        const imageDetails = await inspectImage(buildResult.image);

        // Step 3: Return unified lifecycle result
        return {
            status: 'success',
            project: buildResult.project,
            slug: buildResult.slug,
            runtime: buildResult.runtime,
            image: buildResult.image,
            build: buildResult,
            inspection: imageDetails
        };

    } catch (error) {
        return {
            status: 'failed',
            stage: buildResult ? 'inspection' : 'build',
            build: buildResult || error.buildResult || null,
            image: buildResult?.image || null,
            error: error.message
        };
    }
}

module.exports = {
    runImageLifecycle
};
