
const {
    listOpsPilotImages,
    inspectOpsPilotImage
} = require('./images');

async function runCli({
    args,
    listImages = listOpsPilotImages,
    inspectImage = inspectOpsPilotImage,
    stdout = console.log,
    stderr = console.error
}) {
    const [command, argument] = args;

    try {
        switch (command) {
            case 'list': {
                const images = await listImages();

                if (images.length === 0) {
                    stdout('No OpsPilot images found.');
                    return 0;
                }

                stdout(images);
                stdout(`Total images: ${images.length}`);
                return 0;
            }

            case 'inspect': {
                if (!argument) {
                    throw new Error(
                        'Usage: node cli.js inspect <image:tag>'
                    );
                }

                const details = await inspectImage(argument);

                stdout(JSON.stringify(details, null, 2));
                return 0;
            }

            default:
                throw new Error(
                    'Usage:\n' +
                    '  node cli.js list\n' +
                    '  node cli.js inspect <image:tag>'
                );
        }
    } catch (error) {
        stderr(`Image Management Error: ${error.message}`);
        return 1;
    }
}

if (require.main === module) {
    runCli({
        args: process.argv.slice(2),
        stdout: (value) => {
            if (typeof value === 'string') {
                console.log(value);
            } else {
                console.table(value);
            }
        }
    }).then(exitCode => {
        process.exitCode = exitCode;
    });
}

module.exports = { runCli };
