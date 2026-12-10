import { backupDatabase, readArguments } from './postgres-tools.mjs';

try {
  const args = readArguments(process.argv.slice(2), [
    '--container',
    '--output',
  ]);
  console.log(
    JSON.stringify(
      backupDatabase({
        container: args['--container'],
        outputFile: args['--output'],
      }),
    ),
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
