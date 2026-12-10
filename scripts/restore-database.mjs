import { restoreDatabase, readArguments } from './postgres-tools.mjs';

try {
  const args = readArguments(process.argv.slice(2), [
    '--container',
    '--input',
    '--database',
  ]);
  console.log(
    JSON.stringify(
      restoreDatabase({
        container: args['--container'],
        inputFile: args['--input'],
        databaseName: args['--database'],
      }),
    ),
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
