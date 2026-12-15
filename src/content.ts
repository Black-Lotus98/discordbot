import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_LENGTH = 1700;

export const openContent = (root: string) => {
  const read = (file: string) => {
    const path = join(root, file);
    return existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
  };
  const textProblem = (file: string) => {
    const length = read(file).length;
    if (length === 0) return `${file} is missing or empty`;
    return length > MAX_TEXT_LENGTH
      ? `${file} is ${length} characters (limit ${MAX_TEXT_LENGTH})`
      : undefined;
  };
  const documents = () => {
    const folder = join(root, 'documents');
    if (!existsSync(folder)) return [];
    return readdirSync(folder)
      .filter((name) => !name.startsWith('.'))
      .sort()
      .map((name) => join(folder, name));
  };
  const documentProblems = () => {
    const files = documents();
    if (files.length === 0) return ['documents/ has no files'];
    return files
      .filter((file) => statSync(file).size > MAX_FILE_BYTES)
      .map((file) => `${file} is over Discord's 10 MB limit`);
  };
  const fill = (file: string, values: Record<string, string>) =>
    read(file).replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
  const reminderProblem = () => textProblem('daily-reminder.md');
  const onboardingProblems = () =>
    [textProblem('welcome.md'), ...documentProblems()].filter((problem) => problem !== undefined);

  return {
    documents,
    welcome: (values: Record<string, string>) => fill('welcome.md', values),
    reminder: (values: Record<string, string>) => fill('daily-reminder.md', values),
    reminderProblem,
    onboardingProblems,
    problems: () =>
      [...onboardingProblems(), reminderProblem()].filter((problem) => problem !== undefined),
  };
};

export type Content = ReturnType<typeof openContent>;
