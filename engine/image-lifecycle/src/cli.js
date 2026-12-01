
const {
    runImageLifecycle
} = require('./lifecycle');

async function main() {
    const [, , configPath, tag = 'latest'] = process.argv;

    if (!configPath) {
        throw new Error(
            'Usage: node cli.js <project-config.yaml> [image-tag]'
        );
    }

    const result = await runImageLifecycle({
        configPath,
        tag
    });

    console.log(
        JSON.stringify(result, null, 2)
    );

    if (result.status !== 'success') {
        process.exitCode = 1;
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error(`Image Lifecycle Error: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { main };
